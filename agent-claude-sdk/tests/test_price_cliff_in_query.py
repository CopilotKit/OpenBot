"""A long turn on Claude Haiku 5.5 never sends a step past its price cliff, inside one query too.

Anthropic bills every token of a Claude Haiku 5.5 request at a higher rate once its prompt passes
100,000 tokens (`price_cliffs` in shared/model-call-policy.json). This harness keeps one Claude Code
query running across a turn's steps: each client tool's result is handed to the query that called
it, so the turn's results pile up inside Claude Code, past anything the replay bounds. Only Claude
Code's own compaction bounds that, and it compacts near the window it holds the model to: 1M, or
400K on `auto`, far past the cliff. Claude Code's guide says to set a smaller auto-compact window on
Haiku 5.5 to compact earlier (code.claude.com/docs/en/model-config, "Haiku 5.5 context window and
pricing", read 2026-12-11), but the Claude Code this harness ships (2.1.259) doesn't know Haiku 5.5
and didn't compact here with the window set (measured: 140,722 tokens on the seventh step). So once a
query's last request reaches the trigger a step below the cliff, the harness answers the next step
with a fresh query, whose replay keeps under it (`past_price_cliff`, `replay_budget`).

This runs the real Claude Code this harness ships, through the harness's own route, against a local
stand-in for the Messages API that calls the Bot's fetch tool again and again, each result 20,000
tokens. No request it is sent may pass the cliff, and the turn still reads every page.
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

from test_prompt_too_long import FETCH, TOKEN, _events, _reply, page, tokens  # noqa: E402

HAIKU = "claude-haiku-5-5"
CALLS = 7
RESULT_CHARS = 80_000
SUMMARY = "Summary: the Bot read the release notes pages one by one."


@pytest.fixture
def stand_in():
    """A Messages API that calls the fetch tool `CALLS` times, then answers, and summarises on ask."""
    asked = []
    called = []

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
            if not self.path.startswith("/v1/messages"):
                self._send(404, b"{}", "application/json")
                return
            used = tokens(body)
            if "count_tokens" in self.path:
                self._send(200, json.dumps({"input_tokens": used}).encode(), "application/json")
                return
            asked.append(body)
            names = [tool["name"] for tool in body.get("tools") or []]
            fetch = next((name for name in names if name.endswith("web_fetch")), None)
            # Every page once, across the turn's queries: a fresh query replays what was read.
            done = len(called)
            latest = json.dumps(body["messages"][-1]).lower() if body["messages"] else ""
            # Claude Code's compaction: the conversation, then its ask for a summary of it.
            if "summary" in latest and "tool_result" not in latest:
                blocks = [{"type": "text", "text": SUMMARY}]
            elif fetch and done < CALLS:
                called.append(done)
                blocks = [
                    {"type": "tool_use", "id": f"toolu_fetch_{done}", "name": fetch, "input": {"url": f"https://open.bot/changelog/{done}"}},
                ]
            else:
                blocks = [{"type": "text", "text": "Done reading."}]
            model = body.get("model", "claude-test")
            if body.get("stream"):
                self._send(200, _events(_reply(model, used, blocks)).encode(), "text/event-stream")
            else:
                message = {**_reply(model, used, blocks)[0]["message"], "content": blocks, "stop_reason": "end_turn"}
                self._send(200, json.dumps(message).encode(), "application/json")

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}", asked, called
    finally:
        server.shutdown()
        server.server_close()


@pytest.fixture
def app(monkeypatch, tmp_path, stand_in):
    url, _, _ = stand_in
    monkeypatch.setenv("ANTHROPIC_API_KEY", "synthetic-test-key")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", url)
    monkeypatch.delenv("CLAUDE_CODE_OAUTH_TOKEN", raising=False)
    monkeypatch.setenv("CLAUDE_CODE_MAX_RETRIES", "0")
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / ".claude"))
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    # The fetch tool offered whole, so the stand-in can call it without looking it up first.
    monkeypatch.setenv("ENABLE_TOOL_SEARCH", "false")
    from src import main

    return importlib.reload(main).app


def test_a_long_haiku_5_5_turn_sends_no_step_past_its_price_cliff(app, stand_in):
    from model_call_policy import price_cliff, route_policy

    _, asked, called = stand_in
    cliff = price_cliff(route_policy("anthropic-api"), HAIKU)["above_input_tokens"]
    question = {"id": "user-1", "role": "user", "content": "Read every page of the release notes."}

    def body(run, messages):
        return {
            "threadId": "thread-cliff",
            "runId": run,
            "state": {},
            "messages": messages,
            "tools": [FETCH],
            "context": [],
            "forwardedProps": {"openbotModel": {"model": HAIKU}},
        }

    async def turn():
        thread = [question]
        ends = []
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://harness", timeout=300
        ) as client:
            for step in range(CALLS + 1):
                response = await client.post(
                    "/",
                    headers={"x-openbot-agent-token": TOKEN, "accept": "text/event-stream"},
                    json=body(f"run-{step}", thread),
                )
                assert response.status_code == 200
                events = [
                    json.loads(line.removeprefix("data: "))
                    for line in response.text.splitlines()
                    if line.startswith("data: ")
                ]
                ends.append(events[-1]["type"])
                call = next(
                    (
                        event
                        for event in events
                        if event["type"] == "TOOL_CALL_START" and event["toolCallName"].endswith("web_fetch")
                    ),
                    None,
                )
                if call is None:
                    break
                thread = [
                    *thread,
                    {
                        "id": f"assistant-{step}",
                        "role": "assistant",
                        "content": "",
                        "toolCalls": [
                            {"id": call["toolCallId"], "type": "function", "function": {"name": FETCH["name"], "arguments": "{}"}}
                        ],
                    },
                    {"id": f"result-{step}", "role": "tool", "toolCallId": call["toolCallId"], "content": page(RESULT_CHARS)},
                ]
        return ends

    ends = asyncio.run(turn())
    sizes = [tokens(each) for each in asked]
    # The turn read every page, each run ending as a run does, and its last answered.
    assert ends == ["RUN_FINISHED"] * (CALLS + 1)
    assert len(called) == CALLS
    # It grew past where the room clears, and no request crossed the cliff.
    assert max(sizes) > cliff // 2, sizes
    assert max(sizes) <= cliff, sizes

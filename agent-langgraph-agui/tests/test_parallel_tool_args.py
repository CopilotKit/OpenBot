"""Every call in an answer that holds several keeps the arguments the model wrote for it.

On OpenAI's Responses API one answer can hold several `function_call` items, each streamed as its
own events and told apart by `output_index` and `item_id`
(https://developers.openai.com/api/docs/guides/function-calling, read 18 Dec 2026). Two wires send
those events differently, and both are checked here, through the production endpoint:

- OpenAI's API on a key: each call's `output_item.added`, its argument deltas, `.done`, then the next
  call. Served by aimock, CopilotKit's mock model server, which streams it that way.
- A ChatGPT plan (the Codex backend, `_ChatOpenAICodex`): for an answer with two or more calls it
  sends NO argument deltas. Each call's arguments arrive once, whole, in
  `response.function_call_arguments.done` (and `output_item.done`), and `response.completed` has an
  empty `output`. Captured live and reported independently by TauricResearch/TradingAgents#1672
  (10 Nov 2026), pydantic/pydantic-ai#9996 and BerriAI/litellm#45348. langchain-openai read only the
  deltas until 1.8.1 (17 Nov 2026), so every call in such an answer reached its tool with `{}`: the
  OpenBot dogfooding report of 18 Dec 2026, 177 of 177 parallel calls on a LangChain Bot with a GPT
  model, all on builds from before the pin moved to 1.8.1. The plan's backend is reached only at
  chatgpt.com, so it is answered here by replacing the send of the client the SDK uses, as
  test_model_choice does.

Checked where a tool is run: what the deployment's tool callback receives (`/api/agent-tools/call`,
posted from `AIMessage.tool_calls`), what the run streams for a call the caller owns, and the run's
final snapshot.
"""

import json
import sys
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from uuid import uuid4

import httpx
import httpx2
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))

from aimock import aimock  # noqa: E402
from src import main  # noqa: E402
from test_provider_boundaries import _write_synthetic_chatgpt_store  # noqa: E402

TOKEN = "synthetic-server-token"
MODEL = "gpt-6.1-sol"

# Two calls in one answer, each with arguments of its own, as a Bot asks for two lookups at once.
CALLS = [
    {"id": "call_project", "name": "lookup_project", "arguments": json.dumps({"project_id": "p-41"})},
    {"id": "call_team", "name": "lookup_team", "arguments": json.dumps({"team_id": "t-7"})},
]
WANTED = {call["name"]: json.loads(call["arguments"]) for call in CALLS}


def tool(name, field):
    return {
        "name": name,
        "description": f"Look up one {field}.",
        "parameters": {
            "type": "object",
            "properties": {field: {"type": "string"}},
            "required": [field],
        },
    }


TOOLS = [tool("lookup_project", "project_id"), tool("lookup_team", "team_id")]


@pytest.fixture(autouse=True)
def environment(monkeypatch):
    for name in [
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_BASE_URL",
        "BOT_MODEL",
        "BOT_PROVIDER",
        "CHATGPT_AUTH_FILE",
        "COPILOTKIT_OPENAI_API",
        "GOOGLE_API_KEY",
        "OPENAI_API_BASE",
        "OPENAI_API_KEY",
        "OPENAI_BASE_URL",
    ]:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    monkeypatch.setenv("AGENT_TOOL_TOKEN", "synthetic-callback-token")
    monkeypatch.setenv("BOT_MODEL", MODEL)
    from langchain_openai.chat_models import _client_utils

    _client_utils._cached_sync_httpx_client.cache_clear()
    yield
    _client_utils._cached_sync_httpx_client.cache_clear()


@contextmanager
def on_api_key(monkeypatch, tmp_path):
    """OpenAI's API on a key, answered by aimock: the first request with both calls, the next in
    words. Yields the paths the model was asked on."""
    fixtures = [
        {"match": {"toolName": "lookup_project", "sequenceIndex": 0}, "response": {"toolCalls": CALLS}},
        {"match": {"toolName": "lookup_project", "sequenceIndex": 1}, "response": {"content": "Both found."}},
    ]
    with aimock(fixtures) as mock:
        monkeypatch.setenv("BOT_PROVIDER", "openai")
        monkeypatch.setenv("OPENAI_API_KEY", "sk-aimock-replay")
        monkeypatch.setenv("OPENAI_BASE_URL", f"{mock.url}/v1")
        asked = []
        yield asked
        asked.extend(entry["path"] for entry in mock.journal())


def codex_events(body):
    """The Codex backend's stream for `body`: both calls with their arguments only on `.done`, or,
    once their results are in, a few words."""
    response = {
        # Every answer its own id, as the backend gives it: LangGraph keeps one message per id.
        "id": f"resp_{uuid4().hex}",
        "object": "response",
        "created_at": 0,
        "model": body["model"],
        "status": "in_progress",
        "output": [],
        "parallel_tool_calls": True,
        "tool_choice": "auto",
        "tools": [],
    }
    events = [{"type": "response.created", "response": response}]
    if any(item.get("type") == "function_call_output" for item in body["input"]):
        message = {"id": "msg_codex", "type": "message", "role": "assistant", "status": "completed",
                   "content": [{"type": "output_text", "text": "Both found.", "annotations": []}]}
        events += [
            {"type": "response.output_item.added", "output_index": 0, "item": {**message, "content": [], "status": "in_progress"}},
            {"type": "response.output_text.delta", "output_index": 0, "content_index": 0, "item_id": "msg_codex", "delta": "Both found."},
            {"type": "response.output_item.done", "output_index": 0, "item": message},
        ]
    else:
        for index, call in enumerate(CALLS):
            item = {"id": f"fc_{index}", "type": "function_call", "call_id": call["id"], "name": call["name"]}
            events += [
                {"type": "response.output_item.added", "output_index": index,
                 "item": {**item, "arguments": "", "status": "in_progress"}},
                {"type": "response.function_call_arguments.done", "output_index": index,
                 "item_id": item["id"], "arguments": call["arguments"]},
                {"type": "response.output_item.done", "output_index": index,
                 "item": {**item, "arguments": call["arguments"], "status": "completed"}},
            ]
    # The plan's backend closes with an empty `output`: nothing there fills a call in afterwards.
    events.append({"type": "response.completed", "response": {
        **response, "status": "completed",
        "usage": {"input_tokens": 1, "output_tokens": 1, "total_tokens": 2},
    }})
    return "".join(
        f"event: {event['type']}\ndata: {json.dumps({**event, 'sequence_number': n})}\n\n"
        for n, event in enumerate(events)
    ).encode()


@contextmanager
def on_chatgpt_plan(monkeypatch, tmp_path):
    """A ChatGPT plan: `_ChatOpenAICodex`, answered as the Codex backend answers."""
    auth_file = tmp_path / "chatgpt-auth.json"
    _write_synthetic_chatgpt_store(auth_file)
    monkeypatch.setenv("CHATGPT_AUTH_FILE", str(auth_file))
    send = httpx2.AsyncClient.send
    asked = []

    async def codex(client, request, **kwargs):
        if request.url.host != "chatgpt.com":
            return await send(client, request, **kwargs)
        asked.append(request.url.path)
        return httpx2.Response(
            200,
            content=codex_events(json.loads(request.content)),
            headers={"content-type": "text/event-stream"},
            request=request,
        )

    monkeypatch.setattr(httpx2.AsyncClient, "send", codex)
    yield asked


WIRES = {"openai-api": on_api_key, "chatgpt-plan": on_chatgpt_plan}


@contextmanager
def tool_callback():
    """OpenBot's `/api/agent-tools/call`, recording what each call was run with."""
    received = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            received.append(body)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"text": f"ran {body['name']}"}).encode())

        def log_message(self, *_args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}/api/agent-tools/call", received
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def body(deployment):
    return {
        "threadId": str(uuid4()),
        "runId": str(uuid4()),
        "messages": [{"id": "user-1", "role": "user", "content": "Look up project p-41 and team t-7."}],
        "tools": TOOLS,
        "context": [],
        "state": {},
        "forwardedProps": {
            "openbotDeploymentTools": list(deployment),
            "openbotRun": "synthetic-run-assertion",
        },
    }


async def run(payload):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=main.app), base_url="http://harness"
    ) as client:
        response = await client.post("/", json=payload, headers={"x-openbot-agent-token": TOKEN})
    assert response.status_code == 200
    events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
    assert [e["type"] for e in events if e["type"].startswith("RUN_")] == ["RUN_STARTED", "RUN_FINISHED"], events
    return events


@pytest.mark.asyncio
@pytest.mark.parametrize("wire", WIRES)
async def test_deployment_tools_each_run_with_their_own_arguments(monkeypatch, tmp_path, wire):
    with WIRES[wire](monkeypatch, tmp_path) as asked, tool_callback() as (url, received):
        monkeypatch.setenv("OPENBOT_TOOL_URL", url)
        await run(body(deployment=list(WANTED)))
    assert asked and all(path.endswith("/responses") for path in asked), asked
    assert sorted(call["name"] for call in received) == sorted(WANTED)
    assert {call["name"]: call["args"] for call in received} == WANTED


@pytest.mark.asyncio
@pytest.mark.parametrize("wire", WIRES)
async def test_calls_the_caller_owns_each_carry_their_own_arguments(monkeypatch, tmp_path, wire):
    with WIRES[wire](monkeypatch, tmp_path) as asked:
        events = await run(body(deployment=()))
    assert asked and all(path.endswith("/responses") for path in asked), asked
    names = {e["toolCallId"]: e["toolCallName"] for e in events if e["type"] == "TOOL_CALL_START"}
    assert sorted(names.values()) == sorted(WANTED)
    streamed = {name: "" for name in names.values()}
    for event in events:
        if event["type"] == "TOOL_CALL_ARGS":
            streamed[names[event["toolCallId"]]] += event["delta"]
    assert {name: json.loads(args) for name, args in streamed.items()} == WANTED
    snapshot = [e for e in events if e["type"] == "MESSAGES_SNAPSHOT"][-1]["messages"]
    calls = [call for message in snapshot for call in message.get("toolCalls") or []]
    assert {call["function"]["name"]: json.loads(call["function"]["arguments"]) for call in calls} == WANTED

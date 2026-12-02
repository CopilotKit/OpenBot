"""A step that adds tools, or must answer without them, carries on the query it finds.

FOUND IN THE WASTE AUDIT. A Claude Code query keeps the tools it started with, so a step sent a tool
the query did not hold (one OpenBot's `search_tools` found), or sent no tools at all (the last step
of a built-in Bot's turn, `openbotAnswerOnly`), stopped Claude Code and started a new one, which was
sent the whole thread flattened into one message. Every such step paid for a new process and for the
whole conversation again with nothing of it cached, and the model read its own earlier calls back
as labelled text rather than as the calls they were.

Now the query is kept. A tool the step adds is added to the `ag_ui` server the query holds, and
Claude Code is told to list it again (`toggle_mcp_server`), so the next request carries it (with the
tool search on, as a definition added in the conversation, which leaves the request's start as it
was). A step that may not call a tool is answered by the same query, with a hook that refuses any
call. The conversation goes on as it was, so each request starts with the bytes the last one did:
the prefix the provider's prompt cache keys on.

And on the model endpoint Claude Code's tool search is on, as it is for a full Bot: measured on the
API with 128 real app tools and a 50 KB role, 133,798 input tokens up front without it, 27,932 with.

Measured live on the API (claude-opus-5-5), one built-in Bot turn of three steps (search, call the
found tool, answer) holding 60 app tools: before, three queries, 89,942 tokens written to the cache
and none read; after, one query, 9,923 written and 19,260 read.

These run the real Claude Code this harness ships, through the harness's own routes, against a local
stand-in for the Messages API that plays the model from a script and keeps every request.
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

TOKEN = "valid-test-token"
QUESTION = "Set up a routine that says 'Routine tick' every 15 minutes."
ANSWER = "Your routine is set."
SEARCH = "search_tools"
FOUND = "mcp__routines__create_routine"
FOUND_IN_CLAUDE = f"mcp__ag_ui__{FOUND}"
SEARCH_ANSWER = f"Tools found: {FOUND}\nYou can call them from your next step."
READ = "read_page"


def _events(lines):
    return "".join(f"event: {event['type']}\ndata: {json.dumps(event)}\n\n" for event in lines)


def _reply(model, blocks):
    events = [
        {
            "type": "message_start",
            "message": {
                "id": "msg_test",
                "type": "message",
                "role": "assistant",
                "model": model,
                "content": [],
                "stop_reason": None,
                "stop_sequence": None,
                "usage": {"input_tokens": 10, "output_tokens": 1},
            },
        }
    ]
    stop = "end_turn"
    for index, block in enumerate(blocks):
        if block["type"] == "text":
            start = {"type": "text", "text": ""}
            delta = {"type": "text_delta", "text": block["text"]}
        else:
            stop = "tool_use"
            start = {"type": "tool_use", "id": block["id"], "name": block["name"], "input": {}}
            delta = {"type": "input_json_delta", "partial_json": json.dumps(block["input"])}
        events += [
            {"type": "content_block_start", "index": index, "content_block": start},
            {"type": "content_block_delta", "index": index, "delta": delta},
            {"type": "content_block_stop", "index": index},
        ]
    return events + [
        {"type": "message_delta", "delta": {"stop_reason": stop, "stop_sequence": None}, "usage": {"output_tokens": 5}},
        {"type": "message_stop"},
    ]


def text(words):
    return [{"type": "text", "text": words}]


def call(call_id, name, arguments=None):
    return [{"type": "tool_use", "id": call_id, "name": name, "input": arguments or {}}]


def upfront(body):
    """The tools a request offers whole, not behind the tool search.

    In its `tools`, or added in the conversation itself: Claude Code adds a tool that arrives
    during a session as a block in the messages (`{"tool": {"type": "tool_definition",
    "definition": {...}}}`), which leaves the request's start, and the cache on it, as it was.
    """
    names = {tool["name"] for tool in body.get("tools") or [] if not tool.get("defer_loading")}
    for message in body.get("messages") or []:
        for block in message.get("content") if isinstance(message.get("content"), list) else []:
            tool = block.get("tool") if isinstance(block, dict) else None
            if isinstance(tool, dict) and tool.get("type") == "tool_definition":
                names.add(tool["definition"]["name"])
    return names


def sent(body):
    return json.dumps(body["messages"])


@pytest.fixture
def model():
    """A local Messages API that answers each request with `script(body)` and keeps every one."""
    asked = []
    play = {"script": lambda body: text(ANSWER)}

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
            if "count_tokens" in self.path:
                self._send(200, json.dumps({"input_tokens": len(json.dumps(body)) // 4}).encode(), "application/json")
                return
            asked.append(body)
            blocks = play["script"](body)
            name = body.get("model", "claude-test")
            if body.get("stream"):
                self._send(200, _events(_reply(name, blocks)).encode(), "text/event-stream")
            else:
                message = {**_reply(name, blocks)[0]["message"], "content": blocks, "stop_reason": "end_turn"}
                self._send(200, json.dumps(message).encode(), "application/json")

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}", asked, play
    finally:
        server.shutdown()
        server.server_close()


@pytest.fixture
def app(monkeypatch, tmp_path, model):
    url, _, _ = model
    monkeypatch.setenv("ANTHROPIC_API_KEY", "synthetic-test-key")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", url)
    monkeypatch.delenv("CLAUDE_CODE_OAUTH_TOKEN", raising=False)
    monkeypatch.delenv("ENABLE_TOOL_SEARCH", raising=False)
    monkeypatch.setenv("CLAUDE_CODE_MAX_RETRIES", "0")
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / ".claude"))
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    from src import main

    return importlib.reload(main).app


def tool(name, description=None):
    return {
        "name": name,
        "description": description or f"The {name} tool.",
        "parameters": {"type": "object", "properties": {"query": {"type": "string"}}},
    }


def app_tools(count):
    """A Bot's app tools, each the size of a Composio action's schema (about 2,400 characters)."""
    field = {
        "type": "string",
        "description": "Filter the results by this value. " + "Leave it out to include every item. " * 8,
    }
    return [
        {
            "name": f"mcp__composio-slack__SLACK_ACTION_{index}",
            "description": "Runs one Slack action for the person and returns what Slack answered. " * 6,
            "parameters": {"type": "object", "properties": {f"field_{n}": field for n in range(4)}},
        }
        for index in range(count)
    ]


def body(path, run, messages, tools, answer_only=False):
    props = {"openbotModel": {"model": "claude-sonnet-5-5"}}
    if path == "/model":
        props = {**props, "openbotModelOnly": True, "openbotBotId": "personal-assistant"}
        if answer_only:
            props["openbotAnswerOnly"] = True
    return {
        "threadId": "thread-kept",
        "runId": run,
        "state": {} if path == "/" else None,
        "messages": messages,
        "tools": tools,
        "context": [],
        "forwardedProps": props,
    }


def question():
    return {"id": "user-1", "role": "user", "content": QUESTION}


def called_and_answered(call_id, name, result, index=1):
    return [
        {
            "id": f"assistant-{index}",
            "role": "assistant",
            "content": "",
            "toolCalls": [{"id": call_id, "type": "function", "function": {"name": name, "arguments": "{}"}}],
        },
        {"id": f"result-{index}", "role": "tool", "toolCallId": call_id, "content": result},
    ]


def runs(app, path, *steps):
    """Runs sent one after another to one harness process, as the server sends a turn's steps."""

    async def send():
        done = []
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://harness", timeout=300
        ) as client:
            for step in steps:
                response = await client.post(
                    path,
                    headers={"x-openbot-agent-token": TOKEN, "accept": "text/event-stream"},
                    json=step(done) if callable(step) else step,
                )
                assert response.status_code == 200
                done.append(
                    [
                        json.loads(line.removeprefix("data: "))
                        for line in response.text.splitlines()
                        if line.startswith("data: ")
                    ]
                )
        return done

    return asyncio.run(send())


def errors(events):
    return [event["message"] for event in events if event["type"] == "RUN_ERROR"]


def said(events):
    return "".join(event["delta"] for event in events if event["type"] == "TEXT_MESSAGE_CONTENT")


def calls(events):
    return [(event["toolCallId"], event["toolCallName"]) for event in events if event["type"] == "TOOL_CALL_START"]


def tool_results(body):
    """The tool results a request carries as the API's own blocks, by the call each answers."""
    return {
        block["tool_use_id"]: block
        for message in body["messages"]
        if isinstance(message.get("content"), list)
        for block in message["content"]
        if block.get("type") == "tool_result"
    }


def turn_requests(asked):
    """The requests of the Bot's own turn, less Claude Code's side requests about the session (a
    title for it, say), which quote the conversation inside `<session>`."""
    return [
        request
        for request in asked
        if not json.dumps(request["messages"][0]["content"]).startswith('[{"type": "text", "text": "<session>')
    ]


def one_query(asked):
    """Whether every request of the turn opens with the same first message: one query, carried on."""
    turn = turn_requests(asked)
    return len(turn) > 1 and len({json.dumps(request["messages"][0]) for request in turn}) == 1


@pytest.mark.parametrize("path", ["/model", "/"])
def test_a_step_sent_a_tool_the_search_found_carries_on_its_query(app, model, path):
    _, asked, play = model

    def script(request):
        if "toolu_found" in sent(request):
            return text(ANSWER)
        if "Tools found:" in sent(request):
            if FOUND_IN_CLAUDE in upfront(request):
                return call("toolu_found", FOUND_IN_CLAUDE)
            return text("I don't hold that tool.")
        if f"mcp__ag_ui__{SEARCH}" in upfront(request):
            return call("toolu_search", f"mcp__ag_ui__{SEARCH}", {"query": "create routine"})
        return text("I hold no search.")

    play["script"] = script

    def with_search_result(done):
        assert errors(done[0]) == []
        assert calls(done[0]) == [("toolu_search", SEARCH)]
        return body(
            path,
            "run-2",
            [question(), *called_and_answered("toolu_search", SEARCH, SEARCH_ANSWER)],
            [tool(SEARCH), tool(FOUND)],
        )

    def with_found_result(done):
        assert errors(done[1]) == []
        assert calls(done[1]) == [("toolu_found", FOUND)], "the found tool is called by its own name"
        return body(
            path,
            "run-3",
            [
                question(),
                *called_and_answered("toolu_search", SEARCH, SEARCH_ANSWER),
                *called_and_answered("toolu_found", FOUND, "Routine created.", 2),
            ],
            [tool(SEARCH), tool(FOUND)],
        )

    done = runs(app, path, body(path, "run-1", [question()], [tool(SEARCH)]), with_search_result, with_found_result)
    assert errors(done[2]) == []
    assert said(done[2]) == ANSWER

    # The found tool was held by the query when it was called.
    asking_for_it = next(request for request in turn_requests(asked) if "Tools found:" in sent(request))
    assert FOUND_IN_CLAUDE in upfront(asking_for_it)
    # One query from the first step to the answer: the search's result reached the model as the
    # result of its call, not as a line of a replayed thread.
    assert one_query(asked), "a step that added a tool started a new query and replayed the thread"
    assert "toolu_search" in tool_results(asking_for_it)
    assert "Continue this conversation as the assistant" in json.dumps(turn_requests(asked)[0]["messages"][0])


def test_the_last_step_answers_from_the_same_query_and_calls_nothing(app, model):
    """`openbotAnswerOnly`: the step after which the server takes no more calls."""
    _, asked, play = model
    reader = f"mcp__ag_ui__{READ}"

    def script(request):
        if "toolu_again" in sent(request):
            return text(ANSWER)
        if "toolu_read" in sent(request) and reader in upfront(request):
            # The model reaches for its tool once more on the step that may call none.
            return call("toolu_again", reader, {"query": "the page again"})
        if reader in upfront(request):
            return call("toolu_read", reader, {"query": "the release notes"})
        return text(ANSWER)

    play["script"] = script

    def answer_only(done):
        assert calls(done[0]) == [("toolu_read", READ)]
        return body(
            "/model",
            "run-2",
            [question(), *called_and_answered("toolu_read", READ, "The release notes.")],
            [],
            answer_only=True,
        )

    done = runs(app, "/model", body("/model", "run-1", [question()], [tool(READ)]), answer_only)
    last = done[1]
    assert errors(last) == []
    assert said(last) == ANSWER
    assert calls(last) == [], "the step that may call nothing handed the server a call"
    assert one_query(asked), "the last step started a new query and replayed the thread"
    refused = next(request for request in turn_requests(asked) if "toolu_again" in sent(request))
    again = tool_results(refused)["toolu_again"]
    assert again.get("is_error") is True
    assert "answer" in json.dumps(again["content"]).lower()


def test_the_model_endpoint_looks_its_app_tools_up(app, model):
    """A step holding many app tools sends their definitions only when the model looks for them."""
    _, asked, _ = model
    tools = [tool(SEARCH), *app_tools(127)]
    done = runs(app, "/model", body("/model", "run-1", [question()], tools))
    assert errors(done[0]) == []
    assert said(done[0]) == ANSWER
    first = turn_requests(asked)[0]
    names = {entry["name"] for entry in first.get("tools") or []}
    assert "ToolSearch" in names, "the model endpoint was sent every tool up front"
    assert not [name for name in upfront(first) if "__composio-slack__" in name]
    # OpenBot's own tool is still held up front.
    assert f"mcp__ag_ui__{SEARCH}" in upfront(first)
    assert len(json.dumps(first)) < len(json.dumps(tools)) // 2

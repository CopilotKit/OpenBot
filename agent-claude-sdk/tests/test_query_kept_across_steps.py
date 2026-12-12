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

These run the real Claude Code this harness ships, through the harness's own routes, against aimock
(`shared/aimock.py`), strict, which plays the model from each test's fixtures and keeps every
request. A fixture that calls a tool names it exactly as offered (`toolName`), so the model calls
only a tool the request holds.
"""

import asyncio
import contextlib
import importlib
import json
import sys
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from aimock import aimock  # noqa: E402

TOKEN = "valid-test-token"
QUESTION = "Set up a routine that says 'Routine tick' every 15 minutes."
ANSWER = "Your routine is set."
SEARCH = "search_tools"
SEARCH_IN_CLAUDE = f"mcp__ag_ui__{SEARCH}"
FOUND = "mcp__routines__create_routine"
FOUND_IN_CLAUDE = f"mcp__ag_ui__{FOUND}"
SEARCH_ANSWER = f"Tools found: {FOUND}\nYou can call them from your next step."
READ = "read_page"
READ_IN_CLAUDE = f"mcp__ag_ui__{READ}"
# Claude Code's own side requests (a title for the session, say) offer none of the Bot's tools.
SIDE = {"match": {}, "response": {"content": "Routine setup"}}


def words(text):
    return {"content": text}


def call(call_id, name, arguments=None):
    return {"toolCalls": [{"id": call_id, "name": name, "arguments": json.dumps(arguments or {})}]}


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
def play(monkeypatch, tmp_path):
    """`play(fixtures)`: aimock playing the model from `fixtures` (then words for any side request),
    and the harness's app pointed at it. Returns the app and `asked()`: every Messages request
    aimock received, each body as Claude Code sent it."""
    stack = contextlib.ExitStack()

    def start(fixtures):
        mock = stack.enter_context(aimock([*fixtures, SIDE]))
        monkeypatch.setenv("ANTHROPIC_API_KEY", "synthetic-test-key")
        monkeypatch.setenv("ANTHROPIC_BASE_URL", mock.url)
        monkeypatch.delenv("CLAUDE_CODE_OAUTH_TOKEN", raising=False)
        monkeypatch.delenv("ENABLE_TOOL_SEARCH", raising=False)
        monkeypatch.setenv("CLAUDE_CODE_MAX_RETRIES", "0")
        monkeypatch.setenv("HOME", str(tmp_path))
        monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / ".claude"))
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        from src import main

        def asked():
            return [
                entry["requestBody"]
                for entry in mock.journal()
                if str(entry.get("path") or "").split("?")[0].endswith("/messages")
                and isinstance(entry.get("requestBody"), dict)
            ]

        return importlib.reload(main).app, asked

    with stack:
        yield start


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


def offered(body):
    """Every tool a request names in its `tools`, whole or behind the tool search."""
    return {tool["name"] for tool in body.get("tools") or []}


def turn_requests(asked, holding):
    """The requests of the Bot's own turn: those that offer its tool `holding`. Claude Code's side
    requests about the session (a title for it, say) offer none of the Bot's tools."""
    return [request for request in asked() if holding in offered(request)]


def one_query(asked, holding):
    """Whether every request of the turn opens with the same first message: one query, carried on."""
    turn = turn_requests(asked, holding)
    return len(turn) > 1 and len({json.dumps(request["messages"][0]) for request in turn}) == 1


@pytest.mark.parametrize("path", ["/model", "/"])
def test_a_step_sent_a_tool_the_search_found_carries_on_its_query(play, path):
    app, asked = play(
        [
            # The found tool's result: the answer.
            {"match": {"toolCallId": "toolu_found"}, "response": words(ANSWER)},
            # The search's result: call the tool it found, which only a request holding it can.
            {
                "match": {"toolCallId": "toolu_search", "toolName": FOUND_IN_CLAUDE},
                "response": call("toolu_found", FOUND_IN_CLAUDE),
            },
            {"match": {"toolCallId": "toolu_search"}, "response": words("I don't hold that tool.")},
            # The question: search.
            {"match": {"toolName": SEARCH_IN_CLAUDE}, "response": call("toolu_search", SEARCH_IN_CLAUDE, {"query": "create routine"})},
        ]
    )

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
    asking_for_it = next(request for request in turn_requests(asked, SEARCH_IN_CLAUDE) if "Tools found:" in sent(request))
    assert FOUND_IN_CLAUDE in upfront(asking_for_it)
    # One query from the first step to the answer: the search's result reached the model as the
    # result of its call, not as a line of a replayed thread.
    assert one_query(asked, SEARCH_IN_CLAUDE), "a step that added a tool started a new query and replayed the thread"
    assert "toolu_search" in tool_results(asking_for_it)
    assert "Continue this conversation as the assistant" in json.dumps(turn_requests(asked, SEARCH_IN_CLAUDE)[0]["messages"][0])


def test_the_last_step_answers_from_the_same_query_and_calls_nothing(play):
    """`openbotAnswerOnly`: the step after which the server takes no more calls."""
    app, asked = play(
        [
            {"match": {"toolCallId": "toolu_again"}, "response": words(ANSWER)},
            # The model reaches for its tool once more on the step that may call none.
            {
                "match": {"toolCallId": "toolu_read", "toolName": READ_IN_CLAUDE},
                "response": call("toolu_again", READ_IN_CLAUDE, {"query": "the page again"}),
            },
            {
                "match": {"toolName": READ_IN_CLAUDE, "hasToolResult": False},
                "response": call("toolu_read", READ_IN_CLAUDE, {"query": "the release notes"}),
            },
        ]
    )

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
    assert one_query(asked, READ_IN_CLAUDE), "the last step started a new query and replayed the thread"
    refused = next(request for request in turn_requests(asked, READ_IN_CLAUDE) if "toolu_again" in sent(request))
    again = tool_results(refused)["toolu_again"]
    assert again.get("is_error") is True
    assert "answer" in json.dumps(again["content"]).lower()


def test_the_model_endpoint_looks_its_app_tools_up(play):
    """A step holding many app tools sends their definitions only when the model looks for them."""
    app, asked = play([{"match": {"toolName": SEARCH_IN_CLAUDE}, "response": words(ANSWER)}])
    tools = [tool(SEARCH), *app_tools(127)]
    done = runs(app, "/model", body("/model", "run-1", [question()], tools))
    assert errors(done[0]) == []
    assert said(done[0]) == ANSWER
    first = turn_requests(asked, SEARCH_IN_CLAUDE)[0]
    names = {entry["name"] for entry in first.get("tools") or []}
    assert "ToolSearch" in names, "the model endpoint was sent every tool up front"
    assert not [name for name in upfront(first) if "__composio-slack__" in name]
    # OpenBot's own tool is still held up front.
    assert SEARCH_IN_CLAUDE in upfront(first)
    assert len(json.dumps(first)) < len(json.dumps(tools)) // 2

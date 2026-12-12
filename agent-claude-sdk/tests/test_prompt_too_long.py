"""The first question of a conversation is answered, however large what a tool brought back.

FOUND ON A MAC (OpenBot 1.0.1). A person asked the Personal Assistant, on this harness and a Claude
plan, "what was added to the just updated version of openbot?". It searched the web and Notion, and
the turn ended at once on "Claude turned down the request because this conversation is too long for
the model". It was the first message of a new conversation.

The Claude Code this harness ships (2.1.259) predates the Claude 5.5 models it is run on, and holds a
session on a model ID it does not know to an assumed 200K window. The 5.5 models have 1M. And the
harness left Claude Code's tool search out, so every app tool a Bot holds (up to 128 in a run) went
with every request in full. Reproduced live on the API: 128 real app tools and a 170 KB standing
role came to 182,173 tokens on the first request, and after one web page cut to the server's 20,000
characters Claude Code refused the next request itself, never sending it: "Prompt is too long". Its
own compaction could not recover, because the replay is one first prompt with no earlier exchange to
summarise. A result whose query had ended was replayed whole, too, however large.

These run the real Claude Code this harness ships, through the harness's own routes, against aimock
(`shared/aimock.py`), strict, which plays the model and keeps every request as it was sent. A
deferred tool is offered to the model only once a tool search surfaces it, as on the real API, so a
fixture that calls the Bot's tool by name answers only a request that holds it. Where a test needs
the model to refuse a request as over its window, aimock refuses it with the API's error (400,
`invalid_request_error`, "prompt is too long: N tokens > M maximum", as measured on the real API),
and the test checks from what aimock received that the refused request was over that window and the
answered one under it. Tokens are counted at four characters each: the content here is plain
English, which the real tokenizer counts at more characters a token than that, so a request counted
over a window here the API would refuse too.
"""

import asyncio
import importlib
import json
import sys
import urllib.request
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from aimock import aimock  # noqa: E402

TOKEN = "valid-test-token"
QUESTION = "what was added to the just updated version of openbot?"
ANSWER = "Version 1.0.1 adds signed updates and faster setup."
# "prompt is too long: 1799056 tokens > 1000000 maximum", measured on claude-sonnet-5-5,
# claude-opus-5-5 and claude-haiku-5-5.
WINDOW_5_5 = 1_000_000
CHARS_PER_TOKEN = 4
NOTES = "OpenBot 1.0.1 release notes:"


def tokens(body):
    return len(json.dumps(body)) // CHARS_PER_TOKEN


FETCH = {
    "name": "mcp__parallel__web_fetch",
    "description": "Read web pages by URL.",
    "parameters": {"type": "object", "properties": {"url": {"type": "string"}}},
}
# Claude Code offers a client tool as a tool of the `ag_ui` MCP server.
FETCH_IN_CLAUDE = f"mcp__ag_ui__{FETCH['name']}"
READ_THE_NOTES = {
    "content": "I'll read the release notes.",
    "toolCalls": [
        {"id": "toolu_fetch", "name": FETCH_IN_CLAUDE, "arguments": json.dumps({"url": "https://open.bot/changelog"})}
    ],
}


def too_long(used, window):
    """The API's refusal of a request over the model's window."""
    return {
        "error": {"type": "invalid_request_error", "message": f"prompt is too long: {used} tokens > {window} maximum"},
        "status": 400,
    }


def the_model(*first):
    """The model: it calls the fetch tool once it holds it (looking it up first when it waits behind
    the tool search, as Claude does), and answers once it has the result, as the result of its call
    or in a replayed thread. `first` go before, to refuse a request say. Any other request (Claude
    Code's own side requests, a title for the session) is answered with other words."""
    return [
        *first,
        {"match": {"toolCallId": "toolu_fetch"}, "response": {"content": ANSWER}},
        # A replay carries the result as labelled text in the one message it sends.
        {"match": {"userMessage": NOTES}, "response": {"content": ANSWER}},
        {"match": {"toolCallId": "toolu_search", "toolName": FETCH_IN_CLAUDE}, "response": READ_THE_NOTES},
        {"match": {"toolCallId": "toolu_search"}, "response": {"content": "I found no way to read it."}},
        {
            "match": {"toolName": "ToolSearch"},
            "response": {
                "toolCalls": [
                    {
                        "id": "toolu_search",
                        "name": "ToolSearch",
                        "arguments": json.dumps({"query": f"select:{FETCH_IN_CLAUDE}", "max_results": 5}),
                    }
                ]
            },
        },
        {"match": {"toolName": FETCH_IN_CLAUDE}, "response": READ_THE_NOTES},
        {"match": {}, "response": {"content": "Release notes"}},
    ]


class Model:
    """aimock playing the model, and what it received."""

    def __init__(self, mock):
        self.mock = mock

    def received(self):
        """Every Messages request, oldest first: `(body as Claude Code sent it, status answered)`."""
        return [
            (entry["requestBody"], (entry.get("response") or {}).get("status"))
            for entry in self.mock.journal()
            if str(entry.get("path") or "").split("?")[0].endswith("/messages")
            and isinstance(entry.get("requestBody"), dict)
        ]

    def asked(self):
        """The requests of the Bot's turn, answered: those that offer its fetch tool (Claude Code's
        side requests offer none of the Bot's tools)."""
        return [body for body, status in self.received() if status == 200 and FETCH_IN_CLAUDE in declared(body)]

    def refused(self):
        return [body for body, status in self.received() if status != 200]

    def play(self, fixtures):
        """From now on, the model plays `fixtures` instead."""
        request = urllib.request.Request(f"{self.mock.url}/__aimock/fixtures", method="DELETE")
        urllib.request.urlopen(request, timeout=10).close()
        request = urllib.request.Request(
            f"{self.mock.url}/__aimock/fixtures",
            data=json.dumps({"fixtures": fixtures}).encode(),
            headers={"content-type": "application/json"},
            method="POST",
        )
        urllib.request.urlopen(request, timeout=10).close()


def declared(body):
    """Every tool a request names in its `tools`, offered whole or behind the tool search."""
    return {tool.get("name") for tool in body.get("tools") or []}


def tool_results(body):
    """The tool results a request carries as the API's own blocks, by the call each answers."""
    return {
        block["tool_use_id"]: block
        for message in body["messages"]
        if isinstance(message.get("content"), list)
        for block in message["content"]
        if isinstance(block, dict) and block.get("type") == "tool_result"
    }


def referenced(body):
    """The tools a tool search surfaced in a request: its results' `tool_reference` blocks."""
    return {
        inner.get("tool_name")
        for result in tool_results(body).values()
        if isinstance(result.get("content"), list)
        for inner in result["content"]
        if isinstance(inner, dict) and inner.get("type") == "tool_reference"
    }


@pytest.fixture
def model():
    with aimock(the_model()) as mock:
        yield Model(mock)


@pytest.fixture
def app(monkeypatch, tmp_path, model):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "synthetic-test-key")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", model.mock.url)
    monkeypatch.delenv("CLAUDE_CODE_OAUTH_TOKEN", raising=False)
    monkeypatch.setenv("CLAUDE_CODE_MAX_RETRIES", "0")
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / ".claude"))
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    from src import main

    return importlib.reload(main).app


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
            "parameters": {
                "type": "object",
                "properties": {f"field_{n}": field for n in range(4)},
            },
        }
        for index in range(count)
    ]


def page(chars):
    return ("OpenBot 1.0.1 release notes: signed updates, faster setup. " * (chars // 60 + 1))[:chars]


def run_body(thread, run, messages, tools, model, standing_role=None):
    return {
        "threadId": thread,
        "runId": run,
        "state": {},
        "messages": [
            *([{"id": "standing-role:pa", "role": "system", "content": standing_role}] if standing_role else []),
            *messages,
        ],
        "tools": tools,
        "context": [],
        "forwardedProps": {"openbotModel": {"model": model}},
    }


def _runs(app, path, *steps):
    """Runs sent one after another to one harness process, as the server sends a turn's runs.

    In one event loop, so the query a run leaves waiting on its tool call is still there for the
    run that brings the result. Each step is a run's body, or a function of the events of the runs
    before it that returns one.
    """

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


def _run(app, path, body):
    return _runs(app, path, body)[0]


def errors(events):
    return [event["message"] for event in events if event["type"] == "RUN_ERROR"]


def said(events):
    return "".join(event["delta"] for event in events if event["type"] == "TEXT_MESSAGE_CONTENT")


def question():
    return {"id": "user-1", "role": "user", "content": QUESTION}


def call_and_result(call_id, content):
    return [
        {
            "id": "assistant-1",
            "role": "assistant",
            "content": "I'll read the release notes.",
            "toolCalls": [
                {"id": call_id, "type": "function", "function": {"name": FETCH["name"], "arguments": "{}"}}
            ],
        },
        {"id": "result-1", "role": "tool", "toolCallId": call_id, "content": content},
    ]


def first_question_then_result(app, tools, role, result, model="claude-sonnet-5-5", before_result=None):
    """One question, the Bot's call, then the run the browser sends with its result."""

    def with_result(done):
        assert errors(done[0]) == []
        # The client tool's call: a `ToolSearch` before it is Claude Code's own, answered in the run.
        call = next(
            event
            for event in done[0]
            if event["type"] == "TOOL_CALL_START" and event["toolCallName"].endswith("web_fetch")
        )
        if before_result:
            before_result()
        return run_body(
            "thread-pa",
            "run-2",
            [question(), *call_and_result(call["toolCallId"], result)],
            tools,
            model,
            role,
        )

    first = run_body("thread-pa", "run-1", [question()], tools, model, role)
    return _runs(app, "/", first, with_result)[1]


def with_the_notes(body):
    """Whether a request carries the fetch's result as the result of its call."""
    result = tool_results(body).get("toolu_fetch")
    return result is not None and NOTES in json.dumps(result.get("content"))


def test_a_bot_holding_many_apps_is_sent_their_tools_when_it_looks_for_them(app, model, monkeypatch):
    """The bulk of the reported request: every app tool's definition, on every request.

    Measured on the real API with the adapter's own options: a Bot sent 128 real Composio tools
    (Slack, Gmail, Calendar, HubSpot, Routines, Parallel) and a 50 KB standing role cost 133,798
    input tokens before the person's question was answered, and 27,932 with Claude Code's tool
    search on. Claude Code loads every MCP tool upfront when `ToolSearch` is left out of `--tools`
    (code.claude.com/docs/en/mcp, "Configure tool search"), and the full harness left it out.

    BEHIND A GATEWAY TOO. This Claude Code searches by default only against Anthropic's own API: at
    any other `ANTHROPIC_BASE_URL` it loads every tool upfront unless `ENABLE_TOOL_SEARCH` says
    otherwise (same page, "Tool search through a gateway"). Found live, through a proxy in front
    of Anthropic's API: every request carried each app tool whole and `ToolSearch` was in none. The
    Messages API here is at an address of its own, as a gateway's is, and nothing in the
    environment asks for the search: the harness does.
    """
    monkeypatch.delenv("ENABLE_TOOL_SEARCH", raising=False)
    tools = [FETCH, *app_tools(127)]
    second = first_question_then_result(app, tools, None, page(20_000))
    assert errors(second) == []
    assert said(second) == ANSWER
    asked = model.asked()
    first_request = asked[0]
    sent = [tool["name"] for tool in first_request["tools"] if not tool.get("defer_loading")]
    assert "ToolSearch" in sent
    assert not [name for name in sent if "__composio-slack__" in name or name.endswith("web_fetch")], (
        "every app tool's definition went with the first request"
    )
    # The definitions are a small part of what was sent.
    assert tokens(first_request) < len(json.dumps(tools)) // CHARS_PER_TOKEN // 2
    # The Bot looked its tool up, called it, and was answered with the result.
    assert any(FETCH_IN_CLAUDE in referenced(body) for body in asked)
    assert any(with_the_notes(body) for body in asked)


def test_a_gateway_that_cannot_pass_the_search_on_is_run_without_it(app, model, monkeypatch):
    """`ENABLE_TOOL_SEARCH=false` in the container's environment stands: every tool goes upfront.

    Tool search needs the gateway to pass on `defer_loading`, `tool_reference` blocks and the
    `anthropic-beta` header. Whoever runs one that cannot turns the search off, and the harness
    leaves their choice alone.
    """
    monkeypatch.setenv("ENABLE_TOOL_SEARCH", "false")
    tools = [FETCH, *app_tools(20)]
    second = first_question_then_result(app, tools, None, page(2_000))
    assert errors(second) == []
    assert said(second) == ANSWER
    asked = model.asked()
    first_request = asked[0]
    assert not [tool for tool in first_request["tools"] if tool.get("defer_loading")]
    sent = [tool["name"] for tool in first_request["tools"]]
    assert len([name for name in sent if "__composio-slack__" in name]) == 20
    assert not any(referenced(body) for body in asked)


def test_the_first_question_on_a_claude_5_5_model_is_not_held_to_200k(app, model, monkeypatch):
    """The shape that was reported: one question, a large prompt, one result, a 5.5 model.

    The model's window is 1M. The Claude Code this harness ships does not know the 5.5 models and
    held the session to 200K: past it, the turn ended on "Prompt is too long" and the request was
    never sent. Tool search is off here so the prompt is as large as it was.
    """
    monkeypatch.setenv("ENABLE_TOOL_SEARCH", "false")
    role = "You are a personal assistant for one person.\n\n" + page(790_000)
    second = first_question_then_result(app, [FETCH], role, page(20_000))
    assert errors(second) == [], "the turn ended on 'Prompt is too long' without asking the model"
    assert said(second) == ANSWER
    with_result = [body for body in model.asked() if with_the_notes(body)]
    assert with_result, "the model was asked with the result, not a summary of it"
    # Over 200K with the result in, and far under the model's 1M.
    assert 200_000 < tokens(with_result[0]) < WINDOW_5_5 // 4
    assert model.refused() == []


@pytest.mark.parametrize("path", ["/model", "/"])
def test_a_result_larger_than_the_window_is_cut_and_the_turn_answered(app, model, path):
    """A web page larger than the model's window, in a fresh conversation.

    `/model`: a step of a built-in Bot on a Claude plan, answered from a fresh query that replays the
    thread with this step's result in it (`run_replayed_query`). `/`: a Claude Agent SDK Bot, or a
    subagent of one (the same Bot again, at this endpoint), whose result arrived after its query
    ended, which the full harness answers the same way. The replay sent the result whole.
    """
    huge = page(WINDOW_5_5 * CHARS_PER_TOKEN + 400_000)
    body = run_body("a" * 64, "run-step", [question(), *call_and_result("call-fetch", huge)], [FETCH], "claude-sonnet-5-5")
    if path == "/model":
        body["forwardedProps"] = {
            "openbotModelOnly": True,
            "openbotBotId": "personal-assistant",
            "openbotModel": {"model": "claude-sonnet-5-5"},
        }
    events = _run(app, path, body)

    assert errors(events) == [], "the step was refused as too long"
    assert said(events) == ANSWER
    sent = json.dumps(model.asked()[-1]["messages"])
    assert "OpenBot 1.0.1 release notes" in sent, "the head of the result reaches the model"
    assert "more characters of this result were left out to fit the context window" in sent
    assert "call the tool again asking for less" in sent
    # Nothing the model was sent was over its window.
    assert [tokens(body) for body, _ in model.received() if tokens(body) > WINDOW_5_5] == []


def test_a_turn_still_over_the_window_is_answered_from_the_thread_fitted(app, model):
    """Over the window even with each result at its inline limit: the turn is replayed once, every
    result fitted to the replay's budget, and answered. Refused again, the person is told."""
    tools = [FETCH, *app_tools(10)]
    window = {}

    def narrow_window():
        # A window the request with the whole result is over, and the thread with it fitted is under.
        last = model.asked()[-1]
        window["tokens"] = tokens(last) + 20_000
        over = tokens(last) + len(page(99_000)) // CHARS_PER_TOKEN
        model.play(the_model({"match": {"toolCallId": "toolu_fetch"}, "response": too_long(over, window["tokens"])}))

    second = first_question_then_result(app, tools, None, page(99_000), before_result=narrow_window)

    refused = model.refused()
    assert refused, "the request with the whole result was refused"
    assert all(with_the_notes(body) and tokens(body) > window["tokens"] for body in refused), (
        "only a request over the window was refused"
    )
    assert errors(second) == []
    assert said(second) == ANSWER
    answered = model.asked()[-1]
    assert tokens(answered) <= window["tokens"]
    sent = json.dumps(answered["messages"])
    assert "more characters of this result were left out to fit the context window" in sent
    # The person's question is still what the Bot answers.
    assert QUESTION in sent


def test_a_turn_over_the_window_however_it_is_fitted_says_so(app, model):
    """The genuine case keeps its words: the server turns this into "too long for the model"."""
    # A 100-token window: every request is over it.
    model.play([{"match": {}, "response": too_long(4_000, 100)}])
    events = _run(app, "/", run_body("thread-over", "run-1", [question()], [FETCH], "claude-sonnet-5-5"))
    assert len(errors(events)) == 1
    assert "prompt is too long" in errors(events)[0].lower()
    assert [event["code"] for event in events if event["type"] == "RUN_ERROR"] == ["OPENBOT_MODEL_REFUSED"]
    assert model.refused() and all(tokens(body) > 100 for body in model.refused())

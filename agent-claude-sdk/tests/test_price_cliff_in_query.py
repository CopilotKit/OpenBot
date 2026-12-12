"""A long turn on Claude Haiku 5.5 never sends a step past its price cliff, inside one query too.

Anthropic bills every token of a Claude Haiku 5.5 request at a higher rate once its prompt passes
100,000 tokens (`price_cliffs` in shared/model-call-policy.json). This harness keeps one Claude Code
query running across a turn's steps: each client tool's result is handed to the query that called
it, so the turn's results pile up inside Claude Code, past anything the replay bounds. Only Claude
Code's own compaction bounds that, and it compacts near the window it holds the model to: 1M, or
400K on `auto`, far past the cliff. Claude Code's guide says to set a smaller auto-compact window on
Haiku 5.5 to compact earlier (code.claude.com/docs/en/model-config, "Haiku 5.5 context window and
pricing", read 2026-12-11), but the Claude Code this harness ships (2.1.259) doesn't know Haiku 5.5,
and with the window set it compacts only by asking the model for a summary, a model call of its own
(answered here as Claude Code asks it). So once a query's last request reaches the trigger a step
below the cliff, the harness answers the next step with a fresh query, whose replay keeps under it
(`past_price_cliff`, `replay_budget`).

This runs the real Claude Code this harness ships, through the harness's own route, against aimock
(`shared/aimock.py`), strict: each request that offers the Bot's fetch tool is answered with a call
to it, `CALLS` times, then in words, and each result is 20,000 tokens. No request aimock receives
may pass the cliff, and the turn still reads every page.
"""

import asyncio
import importlib
import json
import sys
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))

from aimock import aimock  # noqa: E402
from test_prompt_too_long import FETCH, TOKEN, page, tokens  # noqa: E402

HAIKU = "claude-haiku-5-5"
CALLS = 7
RESULT_CHARS = 80_000
# The fetch tool as Claude Code offers it to the model: a tool of the harness's `ag_ui` MCP server.
OFFERED = f"mcp__ag_ui__{FETCH['name']}"
COMPACTION_ASK = "create a detailed summary of the conversation so far"
SUMMARY = "<analysis>The Bot is reading the release notes.</analysis>\n<summary>The Bot read the release notes pages one by one.</summary>"


def fixtures():
    """The model's answers, for aimock: the Nth request that offers the fetch tool reads page N,
    `CALLS` pages in all, across the turn's queries, then the turn is answered. A request offering
    no fetch tool (Claude Code titling the session) is answered in words, and Claude Code's ask to
    summarise the conversation with a summary.

    The Messages API reports what a request came to in `message_start` usage, and both the harness
    and Claude Code's compaction read it there. aimock serves a Messages answer's usage as its
    fixture gives it (it estimates none for Messages), so each answer reports what a query that kept
    every page would have reached by then: a result's worth of tokens a page, as `tokens` counts
    them. That is what the one query reaches as it grows, and once the harness has moved to a fresh
    query it reports more than that query holds, never less.
    """
    per_result = tokens(page(RESULT_CHARS))
    answers = [
        {
            "match": {"toolName": OFFERED, "sequenceIndex": index},
            "response": {
                "toolCalls": [
                    {
                        "id": f"toolu_fetch_{index}",
                        "name": OFFERED,
                        "arguments": json.dumps({"url": f"https://open.bot/changelog/{index}"}),
                    }
                ],
                "usage": {"input_tokens": index * per_result, "output_tokens": 12},
            },
        }
        for index in range(CALLS)
    ]
    return [
        # Claude Code's compaction: the conversation, then its ask for a summary of it.
        {"match": {"userMessage": COMPACTION_ASK}, "response": {"content": SUMMARY}},
        *answers,
        {
            "match": {"toolName": OFFERED, "sequenceIndex": CALLS},
            "response": {"content": "Done reading.", "usage": {"input_tokens": CALLS * per_result, "output_tokens": 3}},
        },
        {"match": {}, "response": {"content": "Done reading."}},
    ]


@pytest.fixture
def model():
    with aimock(fixtures()) as mock:
        yield mock


@pytest.fixture
def app(monkeypatch, tmp_path, model):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "synthetic-test-key")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", model.url)
    monkeypatch.delenv("CLAUDE_CODE_OAUTH_TOKEN", raising=False)
    monkeypatch.setenv("CLAUDE_CODE_MAX_RETRIES", "0")
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / ".claude"))
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    # The fetch tool offered whole, so the model can call it without looking it up first.
    monkeypatch.setenv("ENABLE_TOOL_SEARCH", "false")
    from src import main

    return importlib.reload(main).app


def messages_requests(mock):
    """Each Messages API request aimock received, as sent, and whether aimock answered it."""
    return [
        (entry.get("requestBody") or {}, (entry.get("response") or {}).get("status"))
        for entry in mock.journal()
        if str(entry.get("path") or "").split("?")[0].endswith("/v1/messages")
    ]


def test_a_long_haiku_5_5_turn_sends_no_step_past_its_price_cliff(app, model):
    from model_call_policy import price_cliff, route_policy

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
        called = []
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
                called.append(call["toolCallId"])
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
        return ends, called

    ends, called = asyncio.run(turn())
    sent = messages_requests(model)
    sizes = [tokens(each) for each, _ in sent]
    # aimock answered every request: none was one it had no answer for.
    assert [status for _, status in sent if status != 200] == []
    # The turn read every page, each run ending as a run does, and its last answered.
    assert ends == ["RUN_FINISHED"] * (CALLS + 1)
    assert len(called) == CALLS, called
    # It grew past where the room clears, and no request crossed the cliff.
    assert max(sizes) > cliff // 2, sizes
    assert max(sizes) <= cliff, sizes

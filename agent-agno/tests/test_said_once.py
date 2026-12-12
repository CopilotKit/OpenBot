"""What the person sees of a long job on Claude: each line once, and never LiteLLM's placeholder.

Live, Claude Sonnet 5.5 on a 30-step job showed the person "[System: Empty message content
sanitised to satisfy protocol]" 4 to 9 times, and each progress line twice. Driven here as the
server drives a job (see test_progress_reminder.py), with real LiteLLM and Agno and only the
provider's answers scripted, on aimock.
"""

import importlib
import json

from fastapi.testclient import TestClient
from harness_contract import received
from test_progress_reminder import (  # noqa: F401  (`provider` is a fixture)
    LINE,
    TOKEN,
    TOOL,
    _events,
    provider,
    reminders_in,
    run_job,
)

SANITISED = "[System: Empty message content sanitised to satisfy protocol]"


def _said(stream):
    """Every piece of text the stream sent the person, one entry per message."""
    words = {}
    for event in _events(stream):
        if event["type"] == "TEXT_MESSAGE_CONTENT":
            words[event["messageId"]] = words.get(event["messageId"], "") + event["delta"]
    return list(words.values())


def test_a_line_said_alongside_a_tool_call_streams_once(monkeypatch, provider):
    # Steps 2 and 4 say a line with their call; the others only call.
    _, streams = run_job(monkeypatch, provider, "anthropic/claude-sonnet-5-5", steps=5, lines=(2, 4))
    said = [_said(stream) for stream in streams]
    assert said[1] == [LINE], said[1]
    assert said[3] == [LINE], said[3]
    for index in (0, 2, 4):
        assert said[index] == [], said[index]
    # Each step is one message: its words, if any, with its call.
    steps = [m for m in provider[1]["thread"] if m["role"] == "assistant"]
    assert [(m["content"], [c["id"] for c in m.get("toolCalls") or []]) for m in steps] == [
        ("", ["call_1"]),
        (LINE, ["call_2"]),
        ("", ["call_3"]),
        (LINE, ["call_4"]),
        ("", ["call_5"]),
        ("The total overdue is 5,305.", []),
    ]


def test_a_thread_holding_the_placeholder_is_replayed_without_it(monkeypatch, provider):
    """A thread from before the fix holds the placeholder as the Bot's own words, step after step.

    Replayed as it stands, it teaches the model to say it again. Each such step is a silent step,
    so the reminder still comes after the fifth; the placeholder never counted as a line.
    """
    stack, state = provider
    answer = {"match": {"toolName": TOOL["name"]}, "response": {"content": "The total overdue is 5,305."}}
    mock, state["requests"] = stack.enter_context(received([answer]))
    base = mock.url
    messages = [
        {"id": "standing-role:bot", "role": "system", "content": "You are Ledger Bot."},
        {"id": "u1", "role": "user", "content": "Go through the ledger from R1 to the end."},
    ]
    for step in range(1, 7):
        call = {"id": f"call_{step}", "type": "function",
                "function": {"name": TOOL["name"], "arguments": json.dumps({"id": f"R{step}"})}}
        messages += [
            # What Agno's stream leaves before each call: a message with no words.
            {"id": f"empty-{step}", "role": "assistant", "content": ""},
            {"id": f"a{step}", "role": "assistant", "content": SANITISED, "toolCalls": [call]},
            {"id": f"t{step}", "role": "tool", "toolCallId": f"call_{step}", "content": '{"status": "paid"}'},
        ]
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    monkeypatch.setenv("BOT_PROVIDER", "anthropic")
    monkeypatch.setenv("BOT_MODEL", "claude-sonnet-5-5")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", base)
    monkeypatch.delenv("OPENAI_API_BASE", raising=False)
    from src import main

    response = TestClient(importlib.reload(main).app).post(
        "/agui",
        headers={"x-openbot-agent-token": TOKEN},
        json={"threadId": "legacy", "runId": "run-legacy", "state": {}, "messages": messages,
              "tools": [TOOL], "context": [], "forwardedProps": {}},
    )
    assert response.status_code == 200
    assert '"RUN_FINISHED"' in response.text
    [request] = state["requests"]
    assert SANITISED not in json.dumps(request)
    steps = [m["content"] for m in request["messages"] if m["role"] == "assistant"]
    assert len(steps) == 6
    assert all([block["type"] for block in content] == ["tool_use"] for content in steps), steps
    assert len(reminders_in(request)) == 1, "six silent steps, reminded once"
    assert _said(response.text) == ["The total overdue is 5,305."]

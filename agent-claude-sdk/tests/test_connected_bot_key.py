"""The harness runs as a Bot somebody connects, on the Bot's key, with its own Anthropic API key.

Run by an OpenBot deployment, the harness answers only requests carrying the deployment's token
(`MANAGED_AGENT_TOKEN`, in `x-openbot-agent-token`). Run by a person and connected through "Bring
your own agent", there is no such token: OpenBot sends the Key on the Bot's Setup as
`Authorization: <Key>`, and the person's Key is `Bearer <BOT_KEY>`. So the harness takes either,
each only when its setting is, and nothing else.

The full run here goes through the harness's own route, the real Claude Code it ships, and aimock
(strict) as the Messages API at the address the person configured: a step that calls the Bot's tool
and ends on the call, then the run that carries the result on to the answer. The Bot's role, sent as
the run's system message, reaches the model as its instructions.
"""

import asyncio
import importlib
import json
import os
import signal
import subprocess
import sys
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))

from aimock import aimock  # noqa: E402
from test_no_claude_left_after_a_run import claude_processes  # noqa: E402

BOT_KEY = "connected-bot-key"
MANAGED = "managed-deployment-token"
ROLE = "You are the release notes Bot. Sign every answer with RN."
TOOL = {
    "name": "show_card",
    "description": "Show a card to the person.",
    "parameters": {"type": "object", "properties": {"title": {"type": "string"}}},
}
OFFERED = f"mcp__ag_ui__{TOOL['name']}"


def fixtures():
    """The first request offering the Bot's tool calls it; the next, which has its result, answers.
    Anything else Claude Code asks (a session title) is answered in words."""
    return [
        {
            "match": {"toolName": OFFERED, "sequenceIndex": 0},
            "response": {
                "toolCalls": [
                    {"id": "toolu_card", "name": OFFERED, "arguments": json.dumps({"title": "Release 1.3"})}
                ]
            },
        },
        {"match": {"toolName": OFFERED, "sequenceIndex": 1}, "response": {"content": "The card is up. RN"}},
        {"match": {}, "response": {"content": "Release notes"}},
    ]


@pytest.fixture
def model():
    with aimock(fixtures()) as mock:
        yield mock


def _app(monkeypatch, tmp_path, model_url, managed=None, key=None):
    # The person's own credential, against the address they gave Claude Code: never OpenBot's model.
    monkeypatch.setenv("ANTHROPIC_API_KEY", "persons-own-anthropic-key")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", model_url)
    monkeypatch.delenv("CLAUDE_CODE_OAUTH_TOKEN", raising=False)
    monkeypatch.setenv("CLAUDE_CODE_MAX_RETRIES", "0")
    monkeypatch.setenv("ENABLE_TOOL_SEARCH", "false")
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / ".claude"))
    for name, value in (("MANAGED_AGENT_TOKEN", managed), ("BOT_KEY", key)):
        if value is None:
            monkeypatch.delenv(name, raising=False)
        else:
            monkeypatch.setenv(name, value)
    from src import main

    return importlib.reload(main).app


@pytest.fixture
def connected(monkeypatch, tmp_path, model):
    """The harness as a person runs it: a Bot key, and no deployment token."""
    yield _app(monkeypatch, tmp_path, model.url, key=BOT_KEY)
    for pid in claude_processes():
        os.kill(pid, signal.SIGKILL)


def run_input(run, messages):
    return {
        "threadId": "thread-connected",
        "runId": run,
        "state": None,
        "messages": [{"id": "standing-role:bot-1", "role": "system", "content": ROLE}, *messages],
        "tools": [TOOL],
        "context": [],
        "forwardedProps": {},
    }


async def _post(app, path, headers, body):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://harness", timeout=120
    ) as client:
        return await client.post(path, headers={"accept": "text/event-stream", **headers}, json=body)


def _events(response):
    return [
        json.loads(line.removeprefix("data: "))
        for line in response.text.splitlines()
        if line.startswith("data: ")
    ]


def test_a_connected_bot_runs_a_tool_step_and_answers_on_its_key(connected, model):
    key = {"authorization": f"Bearer {BOT_KEY}"}
    question = {"id": "user-1", "role": "user", "content": "Show me the release card."}

    async def turn():
        step = await _post(connected, "/", key, run_input("run-1", [question]))
        assert step.status_code == 200
        first = _events(step)
        # Only what OpenBot reads: not the adapter's raw copy of each assistant message, thinking
        # and all, on top of the events that already carry it.
        assert [e for e in first if e["type"] == "CUSTOM" and e["name"] == "claude:assistant_content"] == []
        calls = [event for event in first if event["type"] == "TOOL_CALL_START"]
        assert first[-1]["type"] == "RUN_FINISHED"
        assert [call["toolCallName"] for call in calls] == [TOOL["name"]]
        call = calls[0]["toolCallId"]
        thread = [
            question,
            {
                "id": "assistant-1",
                "role": "assistant",
                "content": "",
                "toolCalls": [
                    {"id": call, "type": "function", "function": {"name": TOOL["name"], "arguments": "{}"}}
                ],
            },
            {"id": "result-1", "role": "tool", "toolCallId": call, "content": "The card is on screen."},
        ]
        carried = await _post(connected, "/", key, run_input("run-2", thread))
        assert carried.status_code == 200
        return _events(carried)

    second = asyncio.run(turn())
    assert second[-1]["type"] == "RUN_FINISHED"
    said = "".join(event.get("delta", "") for event in second if event["type"] == "TEXT_MESSAGE_CONTENT")
    assert "The card is up." in said

    asked = [
        entry.get("requestBody") or {}
        for entry in model.journal()
        if str(entry.get("path") or "").split("?")[0].endswith("/v1/messages")
        and OFFERED in json.dumps((entry.get("requestBody") or {}).get("tools") or [])
    ]
    # Both of the turn's model requests went to the person's own address, and aimock answered them.
    assert len(asked) == 2
    # The Bot's role reached the model as its instructions, on the key alone.
    assert all(ROLE in json.dumps(body.get("system")) for body in asked)
    # The tool's result reached the model.
    assert "The card is on screen." in json.dumps(asked[-1].get("messages"))


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"authorization": "Bearer wrong-key"},
        {"authorization": BOT_KEY.upper()},
        # The deployment's header carries no Bot key: it is not the way a connected Bot is reached.
        {"x-openbot-agent-token": BOT_KEY},
        # A byte outside ASCII is a wrong key, not a server error.
        {"authorization": b"Bearer \xe9\xe9"},
    ],
)
@pytest.mark.parametrize("path", ["/", "/model", "/model/cancel"])
def test_a_connected_bot_refuses_a_request_without_its_key(connected, model, headers, path):
    body = {"threadId": "thread-refused"} if path.endswith("cancel") else run_input("run-refused", [])
    response = asyncio.run(_post(connected, path, headers, body))
    assert response.status_code == 401
    # Nothing reached the model.
    assert [e for e in model.journal() if str(e.get("path") or "").endswith("/v1/messages")] == []


@pytest.mark.parametrize(
    ("managed", "key", "headers", "status"),
    [
        # A deployment's harness answers its token, exactly as before.
        (MANAGED, None, {"x-openbot-agent-token": MANAGED}, 200),
        (MANAGED, None, {"authorization": f"Bearer {MANAGED}"}, 401),
        # Both set: either one.
        (MANAGED, BOT_KEY, {"x-openbot-agent-token": MANAGED}, 200),
        (MANAGED, BOT_KEY, {"authorization": f"Bearer {BOT_KEY}"}, 200),
        # The Key exactly as typed, without the scheme, is the same key.
        (None, BOT_KEY, {"authorization": BOT_KEY}, 200),
        # Neither set: nothing is answered, whatever it carries.
        (None, None, {"authorization": "Bearer "}, 401),
        (None, None, {"x-openbot-agent-token": ""}, 401),
    ],
)
def test_each_credential_is_honoured_only_when_it_is_set(monkeypatch, tmp_path, managed, key, headers, status):
    app = _app(monkeypatch, tmp_path, "http://127.0.0.1:9", managed=managed, key=key)
    response = asyncio.run(_post(app, "/model/cancel", headers, {"threadId": "never-seen-thread"}))
    assert response.status_code == status


PLAN = "sk-ant-oat01-a-persons-plan"
API_KEY = "sk-ant-api03-a-key"


@pytest.mark.parametrize(
    ("settings", "starts"),
    [
        # A Claude plan is one person's, and a connected Bot can be shared with everyone in an
        # OpenBot: connected, the harness runs on an API key only.
        ({"BOT_KEY": BOT_KEY, "CLAUDE_CODE_OAUTH_TOKEN": PLAN}, False),
        ({"BOT_KEY": BOT_KEY, "MANAGED_AGENT_TOKEN": MANAGED, "CLAUDE_CODE_OAUTH_TOKEN": PLAN}, False),
        ({"BOT_KEY": BOT_KEY, "ANTHROPIC_API_KEY": API_KEY}, True),
        ({"BOT_KEY": BOT_KEY}, False),
        # Started by a deployment, it keeps the plan: OpenBot Desktop's own Claude plan.
        ({"MANAGED_AGENT_TOKEN": MANAGED, "CLAUDE_CODE_OAUTH_TOKEN": PLAN}, True),
        ({"MANAGED_AGENT_TOKEN": MANAGED, "ANTHROPIC_API_KEY": API_KEY}, True),
        # Never both: Anthropic would bill the key and ignore the plan.
        ({"MANAGED_AGENT_TOKEN": MANAGED, "ANTHROPIC_API_KEY": API_KEY, "CLAUDE_CODE_OAUTH_TOKEN": PLAN}, False),
    ],
)
def test_a_connected_bot_starts_on_an_api_key_and_never_on_a_plan(tmp_path, settings, starts):
    """The harness's start, as its image runs it (`uvicorn src.main:app` imports the app first)."""
    env = {
        name: value
        for name, value in os.environ.items()
        if name not in ("BOT_KEY", "MANAGED_AGENT_TOKEN", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN")
    }
    env.update(settings, HOME=str(tmp_path))
    started = subprocess.run(
        [sys.executable, "-c", "import src.main"],
        cwd=Path(__file__).resolve().parents[1],
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert (started.returncode == 0) is starts, started.stderr[-2000:]
    if "BOT_KEY" in settings and "CLAUDE_CODE_OAUTH_TOKEN" in settings and "ANTHROPIC_API_KEY" not in settings:
        # What the person is told to do instead.
        assert "ANTHROPIC_API_KEY" in started.stderr

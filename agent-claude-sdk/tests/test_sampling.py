"""No sampling setting a Claude model refuses ever leaves Claude Code, as this harness runs it.

Claude 4.7 and later refuse `temperature`, `top_p` and `top_k` with a 400 ("`temperature` is
deprecated for this model."), and on API version 2026-10-21 any Claude model refuses any of them. A
framework can send one on its own (Agno sent 0.7 on every call, 12 Dec 2026). This harness sets
none; these run the real Claude Code it ships, on both of its routes (a Claude Agent SDK Bot, and
the model of a built-in Bot on a Claude plan), against aimock started strict
(shared/strict_aimock.py), which refuses a sampling setting as Anthropic does. Every request that
reached it is judged by the shared model-call table (`sampling_to_drop`), under the
`anthropic-version` it was sent with.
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
from strict_aimock import messages_calls, refused_sampling_sent, strict_aimock  # noqa: E402

TOKEN = "valid-test-token"
PROMPT = "Say hello"
REPLY = "hello"


@pytest.fixture
def provider():
    with strict_aimock([{"match": {"userMessage": PROMPT}, "response": {"content": REPLY}}]) as server:
        yield server


@pytest.fixture
def app(monkeypatch, tmp_path, provider):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "synthetic-test-key")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", provider.url)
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
            "messages": [{"id": "m1", "role": "user", "content": PROMPT}],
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
            "messages": [{"id": "m1", "role": "user", "content": PROMPT}],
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
def test_claude_code_sends_no_sampling_its_model_refuses(app, provider, route, model):
    path, body = ROUTES[route]

    answer = _run(app, path, body(model))

    assert answer == REPLY
    calls = messages_calls(provider)
    assert calls
    assert [call["response"]["status"] for call in calls] == [200] * len(calls)
    assert refused_sampling_sent(provider) == []

"""Real ADK/LiteLLM roundtrip; the model is aimock (`shared/aimock.py`), strict, on Chat Completions.

What the provider received is read from aimock's journal.
"""

import asyncio
import importlib
import json
from pathlib import Path
import sys

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from aimock import aimock  # noqa: E402

TOKEN = "test-managed-token"
TOOL_NAME = "read_probe_value"
TOOL_VALUE = "value-returned-by-the-client-tool"
TOOL = {
    "name": TOOL_NAME,
    "description": "Read a validation value.",
    "parameters": {
        "type": "object",
        "properties": {"request_id": {"type": "string"}},
        "required": ["request_id"],
    },
}
USER = {"id": "user", "role": "user", "content": "Read the probe value."}
HELLO = "Say hello."

FIXTURES = [
    # The answer comes only once the tool's result, with its value, is the last thing sent.
    {"match": {"toolResultContains": TOOL_VALUE}, "response": {"content": TOOL_VALUE}},
    # The call comes only for the person's request, with the tool offered and no result yet.
    {
        "match": {"userMessage": USER["content"], "toolName": TOOL_NAME, "hasToolResult": False},
        "response": {
            "toolCalls": [{"id": "call_probe", "name": TOOL_NAME, "arguments": '{"request_id":"probe"}'}]
        },
    },
    {"match": {"userMessage": HELLO}, "response": {"content": "Hello."}},
]


@pytest.fixture
def provider():
    """`(base URL, seen)`: `seen()` lists each request the provider received, oldest first, as
    `(path, body)`, read from aimock's journal."""
    with aimock(FIXTURES) as mock:

        def seen():
            return [
                (str(entry.get("path") or "").split("?")[0], entry.get("requestBody") or entry.get("body") or {})
                for entry in mock.journal()
            ]

        yield f"{mock.url}/v1", seen


@pytest.fixture
def harness(monkeypatch, provider):
    """`(app, seen, keys)`: `keys` holds the authorization each model request was sent with.

    aimock's journal stores a key as `[REDACTED]`, so it is read as the model client sends it.
    """
    base_url, seen = provider
    for name, value in {
        "OPENAI_API_KEY": "synthetic-test-key",
        "OPENAI_BASE_URL": base_url,
        "BOT_PROVIDER": "openai",
        "BOT_MODEL": "gpt-4.1-mini",
        "MANAGED_AGENT_TOKEN": TOKEN,
        "OTEL_SDK_DISABLED": "true",
    }.items():
        monkeypatch.setenv(name, value)
    monkeypatch.delenv("OPENAI_API_BASE", raising=False)
    from src import main

    app = importlib.reload(main).app
    # The run-key layer goes on `AsyncClient.send` once per process, on the app's first request:
    # put it on first, so the wrapper below never takes it away again at teardown.
    from run_model_key import install

    install()
    keys = []
    send = httpx.AsyncClient.send

    async def sending(client, request, *args, **kwargs):
        # Every request addressed to the model (aimock), whatever its route.
        if str(request.url).startswith(base_url):
            keys.append(request.headers.get("authorization"))
        return await send(client, request, *args, **kwargs)

    monkeypatch.setattr(httpx.AsyncClient, "send", sending)
    return app, seen, keys


def decode(response):
    assert response.status_code == 200
    events = [json.loads(line[5:]) for line in response.text.splitlines() if line.startswith("data:")]
    assert not any(event["type"] == "RUN_ERROR" for event in events), events
    assert any(event["type"] == "RUN_FINISHED" for event in events), events
    return events


def test_client_tool_executes_and_its_result_reaches_the_followup_model(harness):
    app, seen, keys = harness
    executed = []

    def read_probe_value(request_id):
        executed.append(request_id)
        assert request_id == "probe"
        return {"value": TOOL_VALUE}

    async def roundtrip():
        body = {
            "threadId": "tool-roundtrip",
            "runId": "first-run",
            "state": {},
            "context": [],
            "forwardedProps": {},
            "messages": [USER],
            "tools": [TOOL],
        }
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://harness") as client:
            first = decode(await client.post("/", headers={"x-openbot-agent-token": TOKEN}, json=body))
            calls = [event for event in first if event["type"] == "TOOL_CALL_START"]
            assert len(calls) == 1, first
            call = calls[0]
            assert call["toolCallName"] == TOOL_NAME
            arguments = "".join(event["delta"] for event in first if event["type"] == "TOOL_CALL_ARGS" and event["toolCallId"] == call["toolCallId"])
            result = read_probe_value(**json.loads(arguments))
            body.update(runId="followup-run", messages=[
                USER,
                {"id": call.get("parentMessageId", "assistant-tool-call"), "role": "assistant", "toolCalls": [{
                    "id": call["toolCallId"], "type": "function",
                    "function": {"name": TOOL_NAME, "arguments": arguments},
                }]},
                {"id": "tool-result", "role": "tool", "toolCallId": call["toolCallId"], "content": json.dumps(result)},
            ])
            return decode(await client.post("/", headers={"x-openbot-agent-token": TOKEN}, json=body))

    final = asyncio.run(asyncio.wait_for(roundtrip(), timeout=30))
    seen = seen()
    assert executed == ["probe"]
    assert len(seen) == 2
    assert keys == ["Bearer synthetic-test-key"] * 2
    for path, body in seen:
        assert path == "/v1/chat/completions"
        assert body["model"] == "gpt-4.1-mini"
    tools = seen[0][1]["tools"]
    assert [tool["function"]["name"] for tool in tools] == [TOOL_NAME]
    assert tools[0]["function"]["parameters"]["properties"]["request_id"]["type"] == "string"
    assert tools[0]["function"]["parameters"]["required"] == ["request_id"]
    results = [message for message in seen[1][1]["messages"] if message["role"] == "tool"]
    assert len(results) == 1
    assert TOOL_VALUE in results[0]["content"]
    answer = "".join(event["delta"] for event in final if event["type"] == "TEXT_MESSAGE_CONTENT")
    assert answer == TOOL_VALUE


@pytest.mark.parametrize("model", ["qwen/qwen3-8b", "openai/gpt-5.6-terra"])
def test_a_namespaced_model_name_is_sent_to_the_endpoint(monkeypatch, provider, model):
    """The whole name the endpoint publishes, including a slash, has to reach it."""
    base_url, seen = provider
    for name, value in {
        "OPENAI_API_KEY": "synthetic-test-key",
        "OPENAI_BASE_URL": base_url,
        "BOT_PROVIDER": "openai",
        "BOT_MODEL": model,
        "MANAGED_AGENT_TOKEN": TOKEN,
        "OTEL_SDK_DISABLED": "true",
    }.items():
        monkeypatch.setenv(name, value)
    monkeypatch.delenv("OPENAI_API_BASE", raising=False)
    from src import main

    app = importlib.reload(main).app

    async def roundtrip():
        body = {
            # One thread and run per case: the adapter keeps a thread's state for the life of the
            # process, so reusing them made the second case answer from the first one's thread.
            "threadId": f"namespaced-model-{model}",
            "runId": f"first-run-{model}",
            "state": {},
            "context": [],
            "forwardedProps": {},
            "messages": [{"id": "user", "role": "user", "content": HELLO}],
            "tools": [],
        }
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://harness"
        ) as client:
            return decode(
                await client.post("/", headers={"x-openbot-agent-token": TOKEN}, json=body)
            )

    asyncio.run(asyncio.wait_for(roundtrip(), timeout=30))
    seen = seen()
    assert seen, "the endpoint was never asked"
    assert seen[0][1]["model"] == model


@pytest.mark.parametrize("headers", [{}, {"x-openbot-agent-token": "wrong-token"}])
def test_client_tools_still_require_the_server_token(harness, headers):
    app, seen, keys = harness

    async def rejected():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://harness") as client:
            return await client.post("/", headers=headers, json={"tools": [TOOL]})

    assert asyncio.run(rejected()).status_code == 401
    assert seen() == []
    assert keys == []

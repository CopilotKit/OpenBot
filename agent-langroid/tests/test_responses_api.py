"""Every OpenAI model the picker lists takes this Bot's tools, in the request shape it accepts.

OpenAI's own words, as its API answered this Bot before:

- `gpt-5.6` and later on Chat Completions, and `gpt-5.4` and `gpt-5.5` with a reasoning effort:
  "Function tools with reasoning_effort are not supported for this model in /v1/chat/completions.
  To use function tools, use /v1/responses".
- The `-pro` models: "This is not a chat model and thus not supported in the v1/chat/completions
  endpoint."
- `gpt-5.5`: "Unsupported value: 'temperature' does not support 0.2 with this model."
- `o3`: "Unsupported parameter: 'parallel_tool_calls' is not supported with this model."

The real Langroid, litellm and AG-UI stack runs here; the model at OPENAI_BASE_URL is aimock
(`shared/aimock.py`), strict, answering in each API's own wire format. Which API each request took,
and what it carried, is read from aimock's journal: the request as the client sent it.
"""

import importlib
import json
import sys
from copy import deepcopy
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from aimock import aimock  # noqa: E402

TOOL = {
    "name": "look_up_order",
    "description": "Look up the status of an order by its number.",
    "parameters": {
        "type": "object",
        "properties": {"order": {"type": "string", "description": "The order number."}},
        "required": ["order"],
    },
}
ARGUMENTS = {"order": "A-1001"}
CALL_ID = "call_order_1"

# The 5.4 and 5.5 families take tools on Chat Completions only without a reasoning effort, and on
# the Responses API either way (OpenAI, 2026-11-17), so every Bot sends them to the Responses API.
RESPONSES_MODELS = [
    "gpt-5.6-luna",
    "gpt-6-sol",
    "gpt-6.1-terra",
    "gpt-6.2-astra",
    "gpt-5.5-pro",
    "o3-pro",
    "gpt-5.5",
    "gpt-5.4-mini",
]
CHAT_MODELS = ["gpt-5.2", "o3", "gpt-4.1-mini"]
# The models that refuse `temperature`. `gpt-5.2` and `gpt-5.4-mini` take it (OpenAI, 2026-11-17).
REASONING = {"o3", *RESPONSES_MODELS} - {"gpt-5.4-mini"}


@pytest.fixture
def provider(monkeypatch):
    """aimock answering a tool turn: the first request offering the tool calls it, the next one
    answers in words with the result it was sent. Yields the aimock and the result the browser
    will send back."""
    result = "shipped-" + uuid4().hex
    with aimock(
        [
            {
                "match": {"toolName": TOOL["name"], "sequenceIndex": 0},
                "response": {
                    "toolCalls": [{"id": CALL_ID, "name": TOOL["name"], "arguments": json.dumps(ARGUMENTS)}]
                },
            },
            {
                "match": {"toolName": TOOL["name"], "sequenceIndex": 1},
                "response": {"content": "Observed: " + result},
            },
        ]
    ) as mock:
        monkeypatch.setenv("OPENAI_API_KEY", "synthetic-key")
        monkeypatch.setenv("BOT_PROVIDER", "openai")
        monkeypatch.setenv("OPENAI_USE_CACHED_CLIENT", "false")
        monkeypatch.setenv("OPENAI_BASE_URL", f"{mock.url}/v1")
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", "test-token")
        monkeypatch.delenv("OPENAI_API_BASE", raising=False)
        monkeypatch.delenv("COPILOTKIT_OPENAI_API", raising=False)
        yield mock, result


def _requests(mock):
    """Each request the provider received, as (route, body as sent), in order."""
    return [
        (str(entry.get("path") or "").split("?")[0], entry.get("requestBody") or entry.get("body") or {})
        for entry in mock.journal()
    ]


def _client(monkeypatch, model):
    monkeypatch.setenv("BOT_MODEL", model)
    from src import main

    return TestClient(importlib.reload(main).app)


def _body(messages, thread):
    return {"threadId": thread, "runId": str(uuid4()), "state": {}, "messages": messages,
            "tools": [deepcopy(TOOL)], "context": [], "forwardedProps": {}}


def _run(client, body):
    response = client.post("/", json=body, headers={"x-openbot-agent-token": "test-token"})
    assert response.status_code == 200
    events = [json.loads(line[5:]) for line in response.text.splitlines() if line.startswith("data:")]
    assert not [e for e in events if e["type"] == "RUN_ERROR"], events
    assert events[-1]["type"] == "RUN_FINISHED", events
    return events


def _tool_call_then_result(client, result):
    """A run that streams a tool call, then the run the browser sends back with its result."""
    thread = str(uuid4())
    question = [{"id": "u1", "role": "user", "content": "Where is order A-1001?"}]
    events = _run(client, _body(question, thread))
    start = next((e for e in events if e["type"] == "TOOL_CALL_START"), None)
    assert start is not None, events
    assert start["toolCallName"] == TOOL["name"]
    assert json.loads("".join(e["delta"] for e in events if e["type"] == "TOOL_CALL_ARGS")) == ARGUMENTS
    assert any(e["type"] == "TOOL_CALL_END" for e in events)
    history = [*question, {
        "id": start["parentMessageId"], "role": "assistant", "toolCalls": [{
            "id": start["toolCallId"], "type": "function",
            "function": {"name": TOOL["name"], "arguments": json.dumps(ARGUMENTS)},
        }],
    }, {"id": "t1", "role": "tool", "toolCallId": start["toolCallId"], "content": result}]
    events = _run(client, _body(history, thread))
    text = "".join(e.get("delta", "") for e in events if e["type"] == "TEXT_MESSAGE_CONTENT")
    assert "Observed: " + result in text
    return start


def _chat_result(body):
    """The tool result a Chat Completions request carries, by the call it answers."""
    return [(m.get("tool_call_id"), m.get("content")) for m in body["messages"] if m.get("role") == "tool"]


@pytest.mark.parametrize("model", RESPONSES_MODELS)
def test_a_responses_only_model_calls_tools_and_reads_results_through_the_responses_api(
    monkeypatch, provider, model
):
    mock, result = provider
    client = _client(monkeypatch, model)

    start = _tool_call_then_result(client, result)

    seen = _requests(mock)
    assert [route for route, _ in seen] == ["/v1/responses", "/v1/responses"]
    first, second = (body for _, body in seen)
    assert first["model"] == model
    tool = next(t for t in first["tools"] if t["name"] == TOOL["name"])
    assert tool["type"] == "function"
    assert tool["parameters"]["properties"] == TOOL["parameters"]["properties"]
    if model in REASONING:
        assert "temperature" not in first
    output = next(i for i in second["input"] if i.get("type") == "function_call_output")
    assert output["call_id"] == start["toolCallId"]
    assert result in json.dumps(output["output"])


@pytest.mark.parametrize("model", CHAT_MODELS)
def test_a_model_that_takes_tools_on_chat_completions_gets_only_the_fields_it_accepts(
    monkeypatch, provider, model
):
    mock, result = provider
    client = _client(monkeypatch, model)

    start = _tool_call_then_result(client, result)

    seen = _requests(mock)
    assert [route for route, _ in seen] == ["/v1/chat/completions", "/v1/chat/completions"]
    assert all(body["model"] == model for _, body in seen)
    assert [call for call, _ in _chat_result(seen[1][1])] == [start["toolCallId"]]
    assert result in json.dumps(_chat_result(seen[1][1]))
    for _, body in seen:
        if model in REASONING:
            assert "temperature" not in body
        if model == "o3":
            assert "parallel_tool_calls" not in body
        else:
            # One call per turn, as Langroid's AG-UI bridge hands calls back one at a time.
            assert body["parallel_tool_calls"] is False


def test_a_model_litellm_does_not_know_stays_on_langroids_own_client(monkeypatch, provider):
    # A model on someone's own hardware, behind an OpenAI-compatible endpoint, and with no key.
    mock, result = provider
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    client = _client(monkeypatch, "qwen3-8b-local")

    _tool_call_then_result(client, result)

    seen = _requests(mock)
    assert [route for route, _ in seen] == ["/v1/chat/completions", "/v1/chat/completions"]
    assert all(body["model"] == "qwen3-8b-local" for _, body in seen)
    assert seen[0][1]["parallel_tool_calls"] is False

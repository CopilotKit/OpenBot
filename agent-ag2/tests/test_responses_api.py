"""OpenAI models that take function tools only on the Responses API get it, tools and results alike.

OpenAI's own words for `gpt-5.6` and later on Chat Completions, and for `gpt-5.4` and `gpt-5.5` with
a reasoning effort: "Function tools with reasoning_effort are not supported for this model in
/v1/chat/completions. To use function tools, use /v1/responses". The `-pro` models are not served
there at all: "This is not a chat model and thus not supported in the v1/chat/completions endpoint."
Reasoning models refuse `temperature`, and `o3` refuses `parallel_tool_calls`.

The real AG2 and OpenAI clients run here; the model at the other end of OPENAI_BASE_URL is aimock
(`shared/aimock.py`), strict, answering in each API's own wire format. Which API each request took,
and what it carried, is read from aimock's journal: the request as the client sent it.
"""

import importlib
import json
import sys
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from aimock import aimock  # noqa: E402

TOKEN = "responses-token"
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
# The usage OpenAI reports on every response, details included: AG2 reads them on the Responses API
# (`input_tokens_details` and `output_tokens_details` are required in OpenAI's own `ResponseUsage`).
USAGE = {
    "input_tokens": 12,
    "input_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 0},
    "output_tokens": 5,
    "output_tokens_details": {"reasoning_tokens": 0},
    "total_tokens": 17,
}

# What the picker lists that OpenAI serves function tools for only on /v1/responses, or, for the
# 5.4 and 5.5 families, only there once a run carries a reasoning effort (OpenAI, 2026-11-17).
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
# Reasoning and non-reasoning models that still take tools on Chat Completions.
CHAT_MODELS = ["gpt-5.2", "o3", "gpt-4.1-mini"]


@pytest.fixture
def provider():
    """aimock answering a tool turn: the first request offering the tool calls it, the next one
    answers in words with the result it was sent. Yields the aimock and the result the browser
    will send back."""
    result = "shipped-" + uuid4().hex
    with aimock(
        [
            {
                "match": {"toolName": TOOL["name"], "sequenceIndex": 0},
                "response": {
                    "toolCalls": [{"id": CALL_ID, "name": TOOL["name"], "arguments": json.dumps(ARGUMENTS)}],
                    "usage": USAGE,
                },
            },
            {
                "match": {"toolName": TOOL["name"], "sequenceIndex": 1},
                "response": {"content": "Observed: " + result, "usage": USAGE},
            },
        ]
    ) as mock:
        yield mock, result


def _requests(mock):
    """Each request the provider received, as (route, body as sent), in order."""
    return [
        (str(entry.get("path") or "").split("?")[0], entry.get("requestBody") or entry.get("body") or {})
        for entry in mock.journal()
    ]


def _app(monkeypatch, base, model, api=None):
    monkeypatch.delenv("OPENAI_API_BASE", raising=False)
    if api is None:
        monkeypatch.delenv("COPILOTKIT_OPENAI_API", raising=False)
    else:
        monkeypatch.setenv("COPILOTKIT_OPENAI_API", api)
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    monkeypatch.setenv("BOT_PROVIDER", "openai")
    monkeypatch.setenv("BOT_MODEL", model)
    monkeypatch.setenv("OPENAI_API_KEY", "test-key")
    monkeypatch.setenv("OPENAI_BASE_URL", f"{base}/v1")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "")
    from src import main

    return TestClient(importlib.reload(main).app)


def _body(messages, thread):
    return {
        "threadId": thread,
        "runId": str(uuid4()),
        "state": {},
        "messages": messages,
        "tools": [TOOL],
        "context": [],
        "forwardedProps": {},
    }


def _run(client, body):
    response = client.post("/", json=body, headers={"x-openbot-agent-token": TOKEN})
    assert response.status_code == 200
    events = [json.loads(line[5:]) for line in response.text.splitlines() if line.startswith("data:")]
    assert not [e for e in events if e["type"] == "RUN_ERROR"], events
    assert events[-1]["type"] == "RUN_FINISHED", events
    return events


def _tool_call_then_result(client, result):
    """One run that calls the tool, then the run the browser sends back with the tool's result."""
    thread = str(uuid4())
    question = [{"id": "u1", "role": "user", "content": "Where is order A-1001?"}]
    events = _run(client, _body(question, thread))
    # AG2 sends a call as AG-UI's TOOL_CALL_CHUNK, which a client expands to start, args and end.
    start = next((e for e in events if e["type"] in ("TOOL_CALL_START", "TOOL_CALL_CHUNK")), None)
    assert start is not None, events
    arguments = json.loads(
        "".join(e.get("delta") or "" for e in events if e["type"] in ("TOOL_CALL_ARGS", "TOOL_CALL_CHUNK"))
    )
    assert start["toolCallName"] == TOOL["name"]
    assert arguments == ARGUMENTS
    assert start["toolCallId"] == CALL_ID
    assert any(e["type"] == "RUN_FINISHED" and start["toolCallId"] in json.dumps(e) for e in events)
    history = [
        *question,
        {
            "id": start.get("parentMessageId") or "a1",
            "role": "assistant",
            "toolCalls": [
                {
                    "id": start["toolCallId"],
                    "type": "function",
                    "function": {"name": TOOL["name"], "arguments": json.dumps(arguments)},
                }
            ],
        },
        {"id": "t1", "role": "tool", "toolCallId": start["toolCallId"], "content": result},
    ]
    events = _run(client, _body(history, thread))
    text = "".join(e.get("delta", "") for e in events if e["type"] in ("TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_CHUNK"))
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
    client = _app(monkeypatch, mock.url, model)

    start = _tool_call_then_result(client, result)

    seen = _requests(mock)
    assert [route for route, _ in seen] == ["/v1/responses", "/v1/responses"]
    first, second = (body for _, body in seen)
    assert first["model"] == model
    tool = next(t for t in first["tools"] if t["name"] == TOOL["name"])
    assert tool["type"] == "function"
    assert tool["parameters"]["properties"] == TOOL["parameters"]["properties"]
    assert "temperature" not in first
    assert {
        "type": "function_call_output",
        "call_id": start["toolCallId"],
        "output": result,
    }.items() <= next(i for i in second["input"] if i.get("type") == "function_call_output").items()


@pytest.mark.parametrize("model", CHAT_MODELS)
def test_a_model_that_takes_tools_on_chat_completions_stays_there_without_refused_fields(
    monkeypatch, provider, model
):
    mock, result = provider
    client = _app(monkeypatch, mock.url, model)

    start = _tool_call_then_result(client, result)

    seen = _requests(mock)
    assert [route for route, _ in seen] == ["/v1/chat/completions", "/v1/chat/completions"]
    assert all(body["model"] == model for _, body in seen)
    assert _chat_result(seen[1][1]) == [(start["toolCallId"], result)]
    for _, body in seen:
        assert "temperature" not in body
        if model == "o3":
            assert "parallel_tool_calls" not in body


@pytest.mark.parametrize(("api", "model", "route"), [
    ("chat", "gpt-5.5", "/v1/chat/completions"),
    ("responses", "gpt-4.1-mini", "/v1/responses"),
])
def test_an_operator_choice_of_openai_api_wins(monkeypatch, provider, api, model, route):
    mock, result = provider
    client = _app(monkeypatch, mock.url, model, api=api)

    _tool_call_then_result(client, result)

    assert [r for r, _ in _requests(mock)] == [route, route]

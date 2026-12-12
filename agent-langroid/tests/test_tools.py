"""The real Langroid/AG-UI stack; the model is aimock (`shared/aimock.py`), strict, answering in
OpenAI's Chat Completions wire format. What the model received is read from aimock's journal."""

import importlib
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from aimock import aimock  # noqa: E402

ARGUMENTS = {"selection": {"labels": ["first", "second"], "enabled": True}}
TOOL = {
    "name": "read_selection",
    "description": "Read the selected items.",
    "parameters": {
        "type": "object",
        "properties": {"selection": {"$ref": "#/$defs/Selection"}},
        "required": ["selection"],
        "additionalProperties": False,
        "$defs": {
            "Selection": {
                "type": "object",
                "properties": {
                    "labels": {"type": "array", "items": {"type": "string"}},
                    "enabled": {"type": "boolean"},
                },
                "required": ["labels", "enabled"],
                "additionalProperties": False,
            }
        },
    },
}


CALL_ID = "provider-call"
# A result that asks the model for another call.
CALL_AGAIN = "CALL_AGAIN"


def _call(name, call_id=CALL_ID):
    return {"toolCalls": [{"id": call_id, "name": name, "arguments": json.dumps(ARGUMENTS)}]}


def _fixtures(result):
    """The model, as fixtures matched in order: each answer only for the input that earns it.

    A result is matched by its text: Langroid sends a call back under an id of its own, which the
    tests check against the call the browser saw.
    """
    return [
        # A result asking for more: call the tool again.
        {"match": {"toolResultContains": CALL_AGAIN}, "response": _call(TOOL["name"], "provider-call-2")},
        # The result of its call: say what it observed.
        {"match": {"toolResultContains": result}, "response": {"content": "Observed: " + result}},
        # A tool offered under the name a run gave it, with that run's own message: call it.
        *(
            {"match": {"toolName": name, "userMessage": name, "hasToolResult": False}, "response": _call(name)}
            for name in ("first", "second")
        ),
        {"match": {"toolName": TOOL["name"], "hasToolResult": False}, "response": _call(TOOL["name"])},
        # No tool offered: answer in words.
        {"match": {"userMessage": "Independent current history."}, "response": {"content": "No tools offered."}},
    ]


class _Requests:
    """Every request body the model received, in arrival order, read from aimock's journal."""

    def __init__(self, mock):
        self._mock = mock

    def _bodies(self):
        return [entry.get("requestBody") or entry.get("body") or {} for entry in self._mock.journal()]

    def __getitem__(self, index):
        return self._bodies()[index]

    def __iter__(self):
        return iter(self._bodies())

    def __len__(self):
        return len(self._bodies())


@pytest.fixture
def boundary(monkeypatch):
    result = "returned-value-" + str(uuid4())
    with aimock(_fixtures(result)) as mock:
        monkeypatch.setenv("OPENAI_API_KEY", "synthetic-key")
        monkeypatch.setenv("BOT_PROVIDER", "openai")
        monkeypatch.setenv("BOT_MODEL", "gpt-4.1-mini")
        # Each test owns a different aimock; don't reuse a client for a closed port.
        monkeypatch.setenv("OPENAI_USE_CACHED_CLIENT", "false")
        monkeypatch.setenv("OPENAI_BASE_URL", f"{mock.url}/v1")
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", "test-token")
        monkeypatch.delenv("OPENAI_API_BASE", raising=False)
        from src import main

        main = importlib.reload(main)
        yield TestClient(main.app), _Requests(mock), result


def body(*, tools=None, messages=None, thread=None):
    return {
        "threadId": thread or str(uuid4()), "runId": str(uuid4()), "state": {},
        "messages": messages or [{"id": "user", "role": "user", "content": "Read the selected items."}],
        "tools": [deepcopy(TOOL)] if tools is None else tools,
        "context": [], "forwardedProps": {},
    }


def run(client, request):
    response = client.post("/", json=request, headers={"x-openbot-agent-token": "test-token"})
    assert response.status_code == 200
    events = [json.loads(line[5:]) for line in response.text.splitlines() if line.startswith("data:")]
    assert not [event for event in events if event["type"] == "RUN_ERROR"], events
    assert events[-1]["type"] == "RUN_FINISHED", events
    return events


def tool_call(events):
    start = next(event for event in events if event["type"] == "TOOL_CALL_START")
    arguments = "".join(event["delta"] for event in events if event["type"] == "TOOL_CALL_ARGS")
    return start, json.loads(arguments)


def result_history(request, start, arguments, result):
    return [*request["messages"], {
        "id": start["parentMessageId"], "role": "assistant", "toolCalls": [{
            "id": start["toolCallId"], "type": "function",
            "function": {"name": start["toolCallName"], "arguments": json.dumps(arguments)},
        }],
    }, {"id": "result", "role": "tool", "toolCallId": start["toolCallId"], "content": result}]


def test_dynamic_nested_schema_and_real_result_reach_the_sdk(boundary):
    from langroid.utils.object_registry import ObjectRegistry

    client, requests, result = boundary
    registered_before = set(ObjectRegistry.registry)
    request = body()
    start, arguments = tool_call(run(client, request))
    assert requests[0]["tools"][0]["function"]["parameters"] == TOOL["parameters"]
    assert requests[0]["parallel_tool_calls"] is False
    assert arguments == ARGUMENTS
    followup = body(thread=request["threadId"], messages=result_history(request, start, arguments, result))
    events = run(client, followup)
    assert requests[1]["messages"][-1] == {"role": "tool", "content": result, "tool_call_id": start["toolCallId"]}
    assert result in "".join(e.get("delta", "") for e in events if e["type"] == "TEXT_MESSAGE_CONTENT")
    assert all(m.get("content") not in {"Done", "Done!"} for m in requests[1]["messages"])
    assert set(ObjectRegistry.registry) == registered_before


def test_followup_can_request_another_tool(boundary):
    client, requests, _ = boundary
    request = body()
    start, arguments = tool_call(run(client, request))
    followup = body(thread=request["threadId"], messages=result_history(request, start, arguments, CALL_AGAIN))
    next_start, next_arguments = tool_call(run(client, followup))
    assert next_start["toolCallName"] == TOOL["name"]
    assert next_arguments == ARGUMENTS
    assert requests[1]["messages"][-1] == {"role": "tool", "content": CALL_AGAIN, "tool_call_id": start["toolCallId"]}


def test_current_input_replaces_tools_and_history_even_on_the_same_thread(boundary):
    client, requests, _ = boundary
    thread = str(uuid4())
    run(client, body(thread=thread))
    run(client, body(thread=thread, tools=[], messages=[{"id": "new", "role": "user", "content": "Independent current history."}]))
    assert not requests[1].get("tools")
    assert [m["content"] for m in requests[1]["messages"] if m["role"] == "user"] == ["Independent current history."]
    assert not any(m.get("tool_calls") or m["role"] == "tool" for m in requests[1]["messages"])


def test_concurrent_runs_do_not_share_tool_schemas_or_messages(boundary):
    client, requests, _ = boundary
    thread = str(uuid4())
    inputs = []
    for name in ["first", "second"]:
        tool = {**deepcopy(TOOL), "name": name}
        inputs.append(body(thread=thread, tools=[tool], messages=[{"id": name, "role": "user", "content": name}]))
    with ThreadPoolExecutor(max_workers=2) as pool:
        outputs = list(pool.map(lambda request: run(client, request), inputs))
    assert [tool_call(events)[0]["toolCallName"] for events in outputs] == ["first", "second"]
    assert len(requests) == 2
    for request in requests:
        tool_name = request["tools"][0]["function"]["name"]
        assert [m["content"] for m in request["messages"] if m["role"] == "user"] == [tool_name]

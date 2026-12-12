"""Real framework/provider contract shared by isolated harness pytest jobs.

Only the model is replayed: aimock (`shared/aimock.py`), strict, answering in each API's own wire
format (Chat Completions or Responses, streamed or not). The harness, framework, AG-UI adapter,
tool schemas, history conversion and continuation all execute normally, and what the model
received is read from aimock's journal.
"""

import asyncio
import importlib
import json
import sys
from pathlib import Path
from uuid import uuid4

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "shared"))
from aimock import aimock  # noqa: E402

CATALOG = "Published skills: refunds — apply the learned refund policy."
SKILL = "Refund policy: consult supporting.txt before answering."
SUPPORT = "The approved refund window is 37 days."
LOAD = "copilotkit_load_skill"
READ = "copilotkit_read_skill_file"
TOOLS = [
    {
        "name": name,
        "description": "Read published skill guidance.",
        "parameters": {
            "type": "object",
            "properties": {
                "skill_name": {"type": "string"},
                **({"path": {"type": "string"}} if name == READ else {}),
            },
            "required": ["skill_name", *(["path"] if name == READ else [])],
            "additionalProperties": False,
        },
    }
    for name in [LOAD, READ]
]


def _call(name):
    arguments = {"skill_name": "refunds", **({"path": "supporting.txt"} if name == READ else {})}
    return {"toolCalls": [{"id": f"call_{name}", "name": name, "arguments": json.dumps(arguments)}]}


# The model, step by step: load the skill, read its supporting file, then answer from it. Each
# step is the Nth request the model receives; what each request carried is asserted on aimock's
# journal below (a framework may add a turn after a tool result, so the answers are by order).
FIXTURES = [
    {"match": {"sequenceIndex": 0}, "response": _call(LOAD)},
    {"match": {"sequenceIndex": 1}, "response": _call(READ)},
    {"match": {"sequenceIndex": 2}, "response": {"content": SUPPORT}},
]


def _tool_results(body):
    """The text of every tool result a request sends the model, on either API."""
    results = []
    for item in body.get("messages") or body.get("input") or []:
        if not isinstance(item, dict):
            continue
        if item.get("role") == "tool":
            results.append(json.dumps(item.get("content"), ensure_ascii=False))
        elif item.get("type") == "function_call_output":
            results.append(json.dumps(item.get("output"), ensure_ascii=False))
    return results


def _normalize_chunks(events):
    # The server's Middleware.runNext uses AG-UI transformChunks. Some native
    # adapters (AG2) use that compact wire form instead of START/ARGS/END.
    normalized = []
    tools = set()
    text = set()
    for event in events:
        if event["type"] == "TOOL_CALL_CHUNK":
            identity = event.get("toolCallId") or next(reversed(tuple(tools)))
            if identity not in tools:
                tools.add(identity)
                normalized.append({**event, "type": "TOOL_CALL_START", "toolCallId": identity})
            if "delta" in event:
                normalized.append({**event, "type": "TOOL_CALL_ARGS", "toolCallId": identity})
        elif event["type"] == "TEXT_MESSAGE_CHUNK":
            identity = event.get("messageId") or next(reversed(tuple(text)))
            text.add(identity)
            if "delta" in event:
                normalized.append({**event, "type": "TEXT_MESSAGE_CONTENT", "messageId": identity})
        else:
            normalized.append(event)
    return normalized


def assert_learning_delivery(monkeypatch, harness, route="/"):
    with aimock(FIXTURES) as mock:
        _assert_learning_delivery(monkeypatch, harness, route, mock)


def _assert_learning_delivery(monkeypatch, harness, route, mock):
    for key, value in {
        "BOT_PROVIDER": "openai", "BOT_MODEL": "gpt-4.1-mini",
        "OPENAI_API_KEY": "synthetic-provider-key", "MANAGED_AGENT_TOKEN": "test-token",
        "OPENAI_BASE_URL": f"{mock.url}/v1",
        "OPENAI_USE_CACHED_CLIENT": "false", "OTEL_SDK_DISABLED": "true",
        "CREWAI_TRACING_ENABLED": "false",
    }.items():
        monkeypatch.setenv(key, value)
    monkeypatch.delenv("OPENAI_API_BASE", raising=False)
    monkeypatch.delenv("CPK_INTELLIGENCE_API_KEY", raising=False)
    # CrewAI intentionally installs its input projector once at import;
    # its model configuration is resolved at run time. Other harnesses
    # construct their configured models at import and may be preloaded by
    # their existing test module during collection.
    loaded = sys.modules.get("src.main")
    main = (
        importlib.reload(loaded)
        if loaded is not None and harness != "agent-crewai"
        else importlib.import_module("src.main")
    )
    app = main.app
    body = {
        "threadId": "learning_" + str(uuid4()), "runId": str(uuid4()), "state": {},
        "messages": [
            {"id": "openbot:learned-skills", "role": "system", "content": CATALOG},
            {"id": "user", "role": "user", "content": "Apply the refund policy."},
        ],
        "context": [{"description": "OpenBot learned skills", "value": CATALOG}],
        "tools": TOOLS, "forwardedProps": {"openbotDeploymentTools": []},
    }

    async def roundtrip():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://harness", follow_redirects=True) as client:
            for expected_name, result in [(LOAD, SKILL), (READ, SUPPORT), (None, None)]:
                response = await client.post(route, headers={"x-openbot-agent-token": "test-token"}, json=body)
                assert response.status_code == 200, (harness, response.text)
                events = _normalize_chunks([json.loads(line[5:]) for line in response.text.splitlines() if line.startswith("data:")])
                assert not [event for event in events if event["type"] == "RUN_ERROR"], (harness, events)
                assert any(event["type"] == "RUN_FINISHED" for event in events), (harness, events)
                calls = [event for event in events if event["type"] == "TOOL_CALL_START"]
                snapshots = [event["messages"] for event in events if event["type"] == "MESSAGES_SNAPSHOT"]
                if not calls and snapshots:
                    answered = {message["toolCallId"] for message in snapshots[-1] if message["role"] == "tool"}
                    for message in snapshots[-1]:
                        for call in message.get("toolCalls", []):
                            if call["id"] in answered:
                                continue
                            calls.append({"type": "TOOL_CALL_START", "toolCallId": call["id"], "toolCallName": call["function"]["name"], "parentMessageId": message["id"]})
                            events.append({"type": "TOOL_CALL_ARGS", "toolCallId": call["id"], "delta": call["function"]["arguments"]})
                if expected_name is None:
                    assert not calls, (harness, events)
                    answer = "".join(event.get("delta", "") for event in events if event["type"] == "TEXT_MESSAGE_CONTENT")
                    if not answer and snapshots:
                        answer = snapshots[-1][-1].get("content", "")
                    assert SUPPORT in answer, (harness, events)
                    return
                assert len(calls) == 1 and calls[0]["toolCallName"] == expected_name, (harness, events)
                call = calls[0]
                arguments = "".join(event["delta"] for event in events if event["type"] == "TOOL_CALL_ARGS" and event["toolCallId"] == call["toolCallId"])
                assert arguments, (harness, events)
                assert json.loads(arguments) == {"skill_name": "refunds", **({"path": "supporting.txt"} if expected_name == READ else {})}
                body["messages"].extend([
                    {"id": call.get("parentMessageId") or str(uuid4()), "role": "assistant", "toolCalls": [{"id": call["toolCallId"], "type": "function", "function": {"name": expected_name, "arguments": arguments}}]},
                    {"id": str(uuid4()), "role": "tool", "toolCallId": call["toolCallId"], "content": result},
                ])
                body["runId"] = str(uuid4())

    asyncio.run(asyncio.wait_for(roundtrip(), timeout=30))
    seen = [entry.get("requestBody") or entry.get("body") or {} for entry in mock.journal()]
    assert len(seen) == 3, (harness, seen)
    assert CATALOG in json.dumps(seen[0], ensure_ascii=False), (harness, seen[0])
    names = {tool.get("name", tool.get("function", {}).get("name")) for tool in seen[0].get("tools", [])}
    assert {LOAD, READ}.issubset(names), (harness, names)
    # Each step's tool result went back to the model: the skill on the second request, the
    # supporting file on the third.
    assert _tool_results(seen[0]) == [], (harness, seen[0])
    assert any(SKILL in result for result in _tool_results(seen[1])), (harness, seen[1])
    assert any(SUPPORT in result for result in _tool_results(seen[2])), (harness, seen[2])

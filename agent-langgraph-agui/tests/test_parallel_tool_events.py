"""Real SDK/AG-UI stream boundaries, including events before snapshots repair them.

The model's answers come from aimock (`test_tool_protocol`'s `boundary`), each in the layout a
provider streams parallel calls in on Chat Completions (`toolCallChunks`): "split", a call's name
with empty arguments and then its argument pieces, call after call; "atomic", each call whole in
one chunk; "batched", every call whole in one chunk; "interleaved", every call's name first, then
argument pieces alternating between the calls.
"""

import asyncio
import json
from contextlib import aclosing
from importlib.metadata import version

import pytest
from ag_ui.core import RunAgentInput
from src import main
from src.tool_runtime import ToolAwareAgent
from test_tool_protocol import ARGUMENTS, call, run_input, run_protocol, snapshot

pytest_plugins = ("test_tool_protocol",)


def calling(names, layout, *, words=None, then=None):
    """The model asked with `names` as the person's message: it calls each of them at once,
    streamed in `layout` (after `words`, when given), and once the results are back answers
    `then`, when given."""
    message = ",".join(names)
    response = {"toolCalls": [call(name) for name in names]}
    if words:
        response["content"] = words
    fixtures = [
        {
            "match": {"userMessage": message, "hasToolResult": False},
            "response": response,
            "toolCallChunks": layout,
            # Arguments in several pieces where the layout splits them.
            "chunkSize": 8,
        }
    ]
    if then:
        fixtures.append(
            {"match": {"userMessage": message, "hasToolResult": True}, "response": {"content": then}}
        )
    return fixtures


def calls_from_events(events):
    calls = {}
    for event in events:
        kind = event["type"]
        if kind == "TOOL_CALL_START":
            cid = event["toolCallId"]
            assert cid not in calls, "a tool call must start exactly once"
            calls[cid] = {"args": "", "end": 0, "parent": event["parentMessageId"]}
        elif kind == "TOOL_CALL_ARGS":
            call = calls[event["toolCallId"]]
            assert call["end"] == 0, "argument after tool end"
            call["args"] += event["delta"]
        elif kind == "TOOL_CALL_END":
            calls[event["toolCallId"]]["end"] += 1
    return calls


@pytest.mark.asyncio
@pytest.mark.parametrize("layout", ["batched", "interleaved", "atomic", "split"])
async def test_every_call_has_complete_args_before_snapshot(boundary, layout):
    names = ["computer_navigate", "computer_run_command"]
    boundary.serve(calling(names, layout, words="Using the computer."))
    events = await run_protocol(run_input(names))
    calls = calls_from_events(events)
    assert set(calls) == {"call-" + name for name in names}
    for each in calls.values():
        assert each["end"] == 1
        assert json.loads(each["args"]) == ARGUMENTS
    text = [e for e in events if e["type"] == "TEXT_MESSAGE_CONTENT"]
    assert "".join(e["delta"] for e in text) == "Using the computer."
    assert {call["parent"] for call in calls.values()} == {text[0]["messageId"]}
    assert boundary["callback"] == []
    owner = next(m for m in snapshot(events) if m.get("toolCalls"))
    assert {each["id"] for each in owner["toolCalls"]} == set(calls)
    for each in owner["toolCalls"]:
        assert json.loads(each["function"]["arguments"]) == json.loads(
            calls[each["id"]]["args"]
        )


@pytest.mark.asyncio
async def test_atomic_first_chunk_includes_arguments(boundary):
    boundary.serve(calling(["computer_navigate"], "atomic"))
    events = await run_protocol(run_input(["computer_navigate"]))
    made = calls_from_events(events)["call-computer_navigate"]
    assert made["end"] == 1
    assert json.loads(made["args"]) == ARGUMENTS


@pytest.mark.asyncio
async def test_abandoned_run_does_not_leave_parallel_tool_slots(boundary):
    # The abandoned run's two calls, then the next run's one. (The next run's message is part of
    # the first's, so the first's fixture comes first: aimock answers with the first that matches.)
    boundary.serve(
        calling(["computer_navigate", "computer_run_command"], "batched")
        + calling(["computer_run_command"], "split")
    )
    agent = ToolAwareAgent(name="openbot", graph=main.graph)
    stream = agent.run(
        RunAgentInput.model_validate(
            run_input(["computer_navigate", "computer_run_command"])
        )
    )
    async for event in stream:
        if event.type == "TOOL_CALL_START":
            break
    await stream.aclose()
    assert agent._tool_streams == {}
    events = [
        e.model_dump(by_alias=True)
        async for e in agent.run(
            RunAgentInput.model_validate(run_input(["computer_run_command"]))
        )
    ]
    calls = calls_from_events(events)
    assert set(calls) == {"call-computer_run_command"}
    assert calls["call-computer_run_command"]["end"] == 1
    assert agent._tool_streams == {}


@pytest.mark.asyncio
async def test_cancelled_consumer_closes_graph_and_resets_call_state(boundary):
    boundary.serve(calling(["computer_navigate"], "split"))
    agent = ToolAwareAgent(name="openbot", graph=main.graph)
    started = asyncio.Event()
    hold = asyncio.Event()

    async def consume():
        async with aclosing(
            agent.run(RunAgentInput.model_validate(run_input(["computer_navigate"])))
        ) as stream:
            async for event in stream:
                if event.type == "TOOL_CALL_START":
                    started.set()
                    await hold.wait()

    task = asyncio.create_task(consume())
    await asyncio.wait_for(started.wait(), timeout=5)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert agent._tool_streams == {}
    assert agent.active_run is None
    assert agent._graph_stream.ag_frame is None


@pytest.mark.asyncio
async def test_batched_deployment_calls_keep_each_signed_result_and_model_turn(
    boundary,
):
    names = ["granted_one", "granted_two"]
    boundary.serve(calling(names, "batched", then="Both results read."))
    events = await run_protocol(run_input(names, deployment=names))
    calls = calls_from_events(events)
    assert set(calls) == {"call-" + name for name in names}
    assert all(each["end"] == 1 for each in calls.values())
    assert {c["body"]["name"] for c in boundary["callback"]} == set(names)
    assert all(
        c["body"]["run"] == "synthetic-run-assertion" for c in boundary["callback"]
    )
    assert len(boundary["model"]) == 2
    results = [m for m in boundary["model"][-1]["messages"] if m["role"] == "tool"]
    assert {m["tool_call_id"] for m in results} == set(calls)
    # Each result is what OpenBot answered for that call.
    assert {m["content"] for m in results} == {"deployment result: public marker 43"}


def test_compatibility_adapter_runs_against_exact_shipped_release():
    assert version("ag-ui-langgraph") == "0.0.45"

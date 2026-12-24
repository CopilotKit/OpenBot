"""A thread's lock is let go when its runs are, so a long-lived harness does not keep one per thread.

FOUND IN THE WASTE AUDIT. `run` takes a lock per thread, so the runs of one turn (a step, the
browser's result, the next step) never overlap, and kept it for the life of the process. Every
conversation, every subagent and every routine run is a thread, so a harness serving an OpenBot for
weeks held a lock for each one it had ever answered.

Real adapter, real AG-UI and SDK message types, and a controlled SDK process boundary, as in
test_tool_search_continuation.py: the fake client calls the one tool it holds when it has no result
for it, runs the configured PostToolUse hooks as the CLI does, and answers once it has one.
"""

import asyncio
import sys
from pathlib import Path

import claude_agent_sdk
import pytest
from ag_ui.core import RunAgentInput
from claude_agent_sdk import (
    AssistantMessage,
    ResultMessage,
    TextBlock,
    ToolResultBlock,
    ToolUseBlock,
    UserMessage,
)

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src.adapter import OpenBotClaudeAgentAdapter

TOOL = "lookup_order"
# A harness that has served an OpenBot for a while: hundreds of conversations, each a thread.
THREADS = 400


def step(thread, run, result=None):
    messages = [{"id": "u", "role": "user", "content": "Where is my order?"}]
    if result:
        call_id, content = result
        messages += [
            {
                "id": "a",
                "role": "assistant",
                "content": "",
                "toolCalls": [
                    {"id": call_id, "type": "function", "function": {"name": TOOL, "arguments": "{}"}}
                ],
            },
            {"id": "t", "role": "tool", "toolCallId": call_id, "content": content},
        ]
    return RunAgentInput.model_validate(
        {
            "threadId": thread,
            "runId": run,
            "state": None,
            "messages": messages,
            "tools": [
                {"name": TOOL, "description": TOOL, "parameters": {"type": "object", "properties": {}}}
            ],
            "context": [],
            "forwardedProps": {"openbotModelOnly": True},
        }
    )


@pytest.fixture
def sdk(monkeypatch):
    class Client:
        def __init__(self, options):
            self.options = options

        async def connect(self):
            pass

        async def disconnect(self):
            pass

        async def interrupt(self):
            pass

        async def query(self, prompt, session_id):
            self.session = session_id
            async for _ in prompt:
                pass

        async def receive_response(self):
            call = ToolUseBlock(id=f"call-{self.session}", name=f"mcp__ag_ui__{TOOL}", input={})
            yield AssistantMessage(content=[call], model="controlled-sdk")
            result = [{"type": "text", "text": "Tool call forwarded to client"}]
            for matcher in self.options.hooks["PostToolUse"]:
                for hook in matcher.hooks:
                    update = await hook(
                        {"hook_event_name": "PostToolUse", "tool_name": call.name}, call.id, {}
                    )
                    result = update.get("hookSpecificOutput", {}).get("updatedMCPToolOutput", result)
            yield UserMessage(content=[ToolResultBlock(tool_use_id=call.id, content=result)])
            yield AssistantMessage(content=[TextBlock(text="It ships today.")], model="controlled-sdk")
            yield ResultMessage(
                subtype="success",
                duration_ms=1,
                duration_api_ms=1,
                is_error=False,
                num_turns=1,
                session_id=self.session,
            )

    monkeypatch.setattr(claude_agent_sdk, "ClaudeSDKClient", Client)


async def run(adapter, input_data):
    async with asyncio.timeout(10):
        return [event async for event in adapter.run(input_data)]


def test_no_lock_is_kept_for_a_thread_once_its_runs_are_done(sdk):
    async def scenario():
        adapter = OpenBotClaudeAgentAdapter(name="model", model_only=True)
        try:

            async def turn(index):
                thread = f"thread-{index}"
                first = await run(adapter, step(thread, f"{thread}-1"))
                assert first[-1].type == "RUN_FINISHED"
                call = next(e.tool_call_id for e in first if e.type == "TOOL_CALL_START")
                # While the query waits on the browser, the next run of the thread still finds it.
                second = await run(adapter, step(thread, f"{thread}-2", (call, "Shipped")))
                assert second[-1].type == "RUN_FINISHED"
                assert not [e for e in second if e.type == "RUN_ERROR"]

            await asyncio.gather(*(turn(index) for index in range(THREADS)))
            assert adapter._segment_locks == {}, (
                f"{len(adapter._segment_locks)} threads still hold a lock after their runs ended"
            )
        finally:
            await adapter.shutdown()

    asyncio.run(scenario())


def test_runs_of_one_thread_still_take_turns(sdk):
    """Two runs of one thread at once: the second waits for the first, then finds its query."""

    async def scenario():
        adapter = OpenBotClaudeAgentAdapter(name="model", model_only=True)
        try:
            first = await run(adapter, step("one", "one-1"))
            call = next(e.tool_call_id for e in first if e.type == "TOOL_CALL_START")
            # The same result twice at once, as a retried request sends it: one carries the query
            # on, and the other, waiting its turn, finds the query gone and starts its own.
            both = await asyncio.gather(
                run(adapter, step("one", "one-2", (call, "Shipped"))),
                run(adapter, step("one", "one-3", (call, "Shipped"))),
            )
            for events in both:
                assert events[-1].type in ("RUN_FINISHED", "RUN_ERROR")
            assert adapter._segment_locks == {}
        finally:
            await adapter.shutdown()

    asyncio.run(scenario())

"""A Claude Agent SDK Bot starts with OpenBot's working rules, because nothing else gives it any.

This harness hands Claude Code the server's own system messages as its whole system prompt
(`system_prompt_in_file`), which replaces Claude Code's own. So "act when you have enough", "report
what you skipped" and every other rule Claude Code would have carried are gone unless OpenBot sends
them. `fixtures/server-instructions.json` is what the server sends a Claude SDK Bot on a routine, kept
byte for byte by the server's own test (the server's tests, "a Claude Agent SDK Bot on a
routine"); this runs it through the adapter and reads the prompt Claude Code is started with.

No provider requests, credentials, or Claude subprocesses: a controlled SDK client records what the
query was given.
"""

import asyncio
import json
import re
import sys
from pathlib import Path

import claude_agent_sdk
import pytest
from ag_ui.core import RunAgentInput
from claude_agent_sdk import AssistantMessage, ResultMessage, TextBlock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src.adapter import OpenBotClaudeAgentAdapter
from test_tool_continuation import started_with

FIXTURE = Path(__file__).parent / "fixtures" / "server-instructions.json"


def section(prompt, tag):
    found = re.search(rf"^<{tag}>\n(.*?)\n</{tag}>$", prompt, re.MULTILINE | re.DOTALL)
    return found.group(1) if found else None


@pytest.fixture
def sdk(monkeypatch):
    clients = []

    class Client:
        def __init__(self, options):
            self.options = options
            self.system_prompt = None
            self.prompt = []
            clients.append(self)

        async def connect(self):
            # Claude Code reads its system prompt when it starts, from the file it is given.
            self.system_prompt = started_with(self.options)

        async def disconnect(self):
            pass

        async def interrupt(self):
            pass

        async def query(self, prompt, session_id):
            if isinstance(prompt, str):
                self.prompt.append(prompt)
            else:
                async for message in prompt:
                    self.prompt.append(message)

        async def receive_response(self):
            yield AssistantMessage(content=[TextBlock(text="ok")], model="controlled-sdk")
            yield ResultMessage(
                subtype="success",
                duration_ms=1,
                duration_api_ms=1,
                is_error=False,
                num_turns=1,
                session_id="thread-cycle-plan",
            )

    monkeypatch.setattr(claude_agent_sdk, "ClaudeSDKClient", Client)
    return clients


def test_a_routine_starts_claude_code_with_openbots_working_rules(sdk):
    sent = json.loads(FIXTURE.read_text(encoding="utf-8"))["messages"]
    role = sent[0]["content"]
    request = RunAgentInput.model_validate(
        {
            "threadId": "thread-cycle-plan",
            "runId": "run-1",
            "state": {},
            # The instructions, then the firing: the routine's words, with its time and run mode.
            "messages": sent,
            "tools": [],
            "context": [],
            "forwardedProps": {},
        }
    )

    async def scenario():
        adapter = OpenBotClaudeAgentAdapter(name="test")
        try:
            async with asyncio.timeout(2):
                finished = [event async for event in adapter.run(request)]
            assert finished[-1].type == "RUN_FINISHED"
        finally:
            await adapter.shutdown()

    asyncio.run(scenario())
    system_prompt = sdk[-1].system_prompt
    # What Claude Code is told on its first turn: the text of each block it is sent.
    told = "\n".join(
        block["text"]
        for message in sdk[-1].prompt
        if isinstance(message, dict)
        for block in message["message"]["content"]
        if block.get("type") == "text"
    )

    # How to work and when to ask: each section as the server wrote it.
    for tag in ("how_to_work", "asking", "replies", "sources", "untrusted_content"):
        written = section(role, tag)
        assert written, f"the server sent no <{tag}> section"
        assert section(system_prompt, tag) == written, f"<{tag}> did not reach Claude Code"
    assert "take it in the same reply instead of saying you will" in system_prompt
    # That nobody is watching is this run's, told on the firing beside its time, so the instructions
    # are the same for every run of the Bot and its cached start is read by the next one.
    firing = sent[-1]["content"]
    run_mode = section(firing, "run_mode")
    assert run_mode, "the server sent no <run_mode> on the firing"
    assert section(system_prompt, "run_mode") is None
    assert json.dumps(run_mode)[1:-1] in told, "<run_mode> did not reach Claude Code"
    assert "Nobody is watching this run" in told
    assert "What I could not confirm" in told
    # A person's long job gets a line before it and then only what changes the result (parity round
    # 4: Claude keeps narration to a minimum); a routine, which nobody reads while it runs, gets none.
    # The same words every Bot is sent, whatever runs it.
    assert "While you work, say little." in section(system_prompt, "replies")
    assert "natural milestone" not in system_prompt
    assert "do not announce or narrate your steps" not in system_prompt
    assert (
        "write nothing while you work, neither what you are about to do nor progress updates"
        in run_mode
    )
    # A finished job's report: a sentence or two, one more for what to check, shown by example.
    # Claude Sonnet 5.5 here wrote 166 to 252 words for a three-app job, as it did on OpenBot's own
    # runner, where GPT-5.6 Terra took 45 to 84.
    assert "Add a sentence only for what the person must check" in system_prompt
    assert "a whole report is: 'I saved this week's 4 invoices" in system_prompt
    assert "then anything you could not confirm, a sentence each" not in system_prompt
    # The claims rule is kept, and an inference is still called unconfirmed.
    assert "call anything you could not check unconfirmed; an inference, however likely, is still unconfirmed." in system_prompt
    # A result in parts is read to its end before it is summed up, or what was not read is said first.
    flat = " ".join(system_prompt.split())
    assert (
        "When a result says it was cut, or that it is one part of several, read every part before you"
        " summarize it or answer from it" in flat
    )
    assert "say what you did not read at the start of your reply" in flat
    # Claude Code's own "you don't need to wrap up early or hand off mid-task" is lost when OpenBot's
    # role replaces its prompt, so OpenBot says it (parity round 4): a long run is condensed for it.
    assert "A long job never needs wrapping up early: this conversation is condensed for you as it grows" in flat
    # No separate closing check, as in Claude Code's own prompt: the gate is on the claim, on Claude as
    # on any model. A claim about how the work behaves needs a try of that case.
    assert "Finished work has been through one check" not in flat
    assert "A claim about how your work behaves ('it never errors', 'every link works') needs a try of that case in this run" in flat
    # The computer's rules, the Gusto one included, go to a run offered the computer; a routine with
    # none is not sent them (parity round 4).
    assert "When you have a computer and the person asks you" not in flat
    assert "<subagents>" not in system_prompt
    # Told OpenBot asks before what it gives the Bot, so the Bot does not ask a second time.
    assert "When you use the apps and tools OpenBot gives you, OpenBot asks" in system_prompt
    # The server's instructions are the whole prompt, first: Claude Code's own is not added.
    assert system_prompt.startswith("<identity>\nYou are Risk")

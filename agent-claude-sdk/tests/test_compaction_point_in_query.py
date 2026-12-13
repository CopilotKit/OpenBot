"""A long turn on Claude Haiku 5.5 compacts inside its query where Claude Code's rule says, past the
price cliff, as Claude Code does.

Anthropic bills every token of a Claude Haiku 5.5 request at a higher rate once its prompt passes
100,000 tokens (`price_cliffs` in shared/model-call-policy.json). Claude Code still compacts it near
400K, as every current native-1M model ("Current models with a native 1M window compact near 400K
tokens", code.claude.com/docs/en/model-config, read 12 Dec 2026), and OpenBot keeps every Claude
route by Claude Code's rule (`room_rules.claude_code`). This harness keeps one Claude Code query
running across a turn's steps: each client tool's result is handed to the query that called it, so
only Claude Code's own compaction bounds the turn, and the harness holds it to the rule's window
(`AUTO_COMPACT_WINDOW`). Claude Code then compacts by itself about 33,000 tokens short of it: at the
rule's compaction point, 367,000, not at the cliff.

This runs the real Claude Code this harness ships, through the harness's own route, against aimock,
strict: each request that offers the Bot's fetch tool is answered with a call to it, `CALLS` times,
then in words, each result is 20,000 tokens, and every answer reports the input tokens its request
carries, as the API does. Claude Code compacts only once a request reached the rule's compaction
point, no request passes the rule's window, and the turn still reads every page.
"""

import asyncio
import importlib
import json
import re
import shutil
import subprocess
import sys
import tempfile
import threading
from contextlib import contextmanager
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))

from aimock import Aimock, cli  # noqa: E402
from test_prompt_too_long import FETCH, TOKEN, page, tokens  # noqa: E402

HAIKU = "claude-haiku-5-5"
# Pages enough to carry the query past the rule's compaction point once, about 20,000 tokens each.
CALLS = 22
RESULT_CHARS = 80_000
# The fetch tool as Claude Code offers it to the model: a tool of the harness's `ag_ui` MCP server.
OFFERED = f"mcp__ag_ui__{FETCH['name']}"
COMPACTION_ASK = "create a detailed summary of the conversation so far"
SUMMARY = "<analysis>The Bot is reading the release notes.</analysis>\n<summary>The Bot read the release notes pages one by one.</summary>"


def fixtures():
    """The model's answers, for aimock: the Nth request that offers the fetch tool reads page N,
    `CALLS` pages in all, across the turn's queries, then the turn is answered. A request offering
    no fetch tool (Claude Code titling the session) is answered in words, and Claude Code's ask to
    summarise the conversation with a summary.

    The Messages API reports what each request came to in `message_start` usage, and both the
    harness and Claude Code's compaction read it there. Every answer here reports what its own
    request carries (`"carried"`, `aimock_carried.mjs`), as the API does.
    """
    usage = {"input_tokens": "carried", "output_tokens": 12}
    answers = [
        {
            "match": {"toolName": OFFERED, "sequenceIndex": index},
            "response": {
                "toolCalls": [
                    {
                        "id": f"toolu_fetch_{index}",
                        "name": OFFERED,
                        "arguments": json.dumps({"url": f"https://open.bot/changelog/{index}"}),
                    }
                ],
                "usage": usage,
            },
        }
        for index in range(CALLS)
    ]
    return [
        # Claude Code's compaction: the conversation, then its ask for a summary of it.
        {"match": {"userMessage": COMPACTION_ASK}, "response": {"content": SUMMARY, "usage": usage}},
        *answers,
        {"match": {"toolName": OFFERED, "sequenceIndex": CALLS}, "response": {"content": "Done reading.", "usage": usage}},
        {"match": {}, "response": {"content": "Done reading.", "usage": usage}},
    ]


@contextmanager
def aimock_carried(fixtures):
    """aimock serving `fixtures`, strict, each Anthropic answer whose usage is `"carried"` reporting
    the input tokens its request carries (`aimock_carried.mjs`)."""
    node = shutil.which("node") or shutil.which("bun")
    assert node, "aimock runs on Node.js (or Bun)"
    with tempfile.TemporaryDirectory(prefix="aimock-") as folder:
        path = Path(folder) / "fixtures.json"
        path.write_text(json.dumps({"fixtures": fixtures}))
        launcher = Path(__file__).with_name("aimock_carried.mjs")
        process = subprocess.Popen(
            [node, str(launcher), str(cli().with_name("index.js")), str(path)],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )
        output: list[str] = []
        address: list[str] = []
        ready = threading.Event()

        def read() -> None:
            assert process.stdout is not None
            for line in process.stdout:
                output.append(line)
                found = re.search(r"listening on (http://\S+)", line)
                if found and not address:
                    address.append(found.group(1).rstrip("/"))
                    ready.set()
            ready.set()

        threading.Thread(target=read, daemon=True).start()
        try:
            if not ready.wait(30) or not address:
                raise RuntimeError("aimock did not start:\n" + "".join(output))
            yield Aimock(address[0])
        finally:
            process.terminate()
            try:
                process.wait(10)
            except subprocess.TimeoutExpired:
                process.kill()


@pytest.fixture
def model():
    with aimock_carried(fixtures()) as mock:
        yield mock


@pytest.fixture
def app(monkeypatch, tmp_path, model):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "synthetic-test-key")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", model.url)
    monkeypatch.delenv("CLAUDE_CODE_OAUTH_TOKEN", raising=False)
    monkeypatch.setenv("CLAUDE_CODE_MAX_RETRIES", "0")
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / ".claude"))
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    # The fetch tool offered whole, so the model can call it without looking it up first.
    monkeypatch.setenv("ENABLE_TOOL_SEARCH", "false")
    from src import main

    return importlib.reload(main).app


def messages_requests(mock):
    """Each Messages API request aimock received, as sent, and whether aimock answered it."""
    return [
        (entry.get("requestBody") or {}, (entry.get("response") or {}).get("status"))
        for entry in mock.journal()
        if str(entry.get("path") or "").split("?")[0].endswith("/v1/messages")
    ]


def test_a_long_haiku_5_5_turn_compacts_at_claude_codes_point_not_its_price_cliff(app, model):
    from model_call_policy import price_cliff, route_policy

    from src.replay import claude_code_rule

    cliff = price_cliff(route_policy("anthropic-api"), HAIKU)["above_input_tokens"]
    rule = claude_code_rule(HAIKU)
    question = {"id": "user-1", "role": "user", "content": "Read every page of the release notes."}

    def body(run, messages):
        return {
            "threadId": "thread-compact-point",
            "runId": run,
            "state": {},
            "messages": messages,
            "tools": [FETCH],
            "context": [],
            "forwardedProps": {"openbotModel": {"model": HAIKU}},
        }

    async def turn():
        thread = [question]
        ends = []
        called = []
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://harness", timeout=300
        ) as client:
            for step in range(CALLS + 1):
                response = await client.post(
                    "/",
                    headers={"x-openbot-agent-token": TOKEN, "accept": "text/event-stream"},
                    json=body(f"run-{step}", thread),
                )
                assert response.status_code == 200
                events = [
                    json.loads(line.removeprefix("data: "))
                    for line in response.text.splitlines()
                    if line.startswith("data: ")
                ]
                ends.append(events[-1]["type"])
                call = next(
                    (
                        event
                        for event in events
                        if event["type"] == "TOOL_CALL_START" and event["toolCallName"].endswith("web_fetch")
                    ),
                    None,
                )
                if call is None:
                    break
                called.append(call["toolCallId"])
                thread = [
                    *thread,
                    {
                        "id": f"assistant-{step}",
                        "role": "assistant",
                        "content": "",
                        "toolCalls": [
                            {"id": call["toolCallId"], "type": "function", "function": {"name": FETCH["name"], "arguments": "{}"}}
                        ],
                    },
                    {"id": f"result-{step}", "role": "tool", "toolCallId": call["toolCallId"], "content": page(RESULT_CHARS)},
                ]
        return ends, called

    ends, called = asyncio.run(turn())
    sent = messages_requests(model)
    sizes = [tokens(each) for each, _ in sent]
    compactions = [
        size
        for (each, _), size in zip(sent, sizes)
        if COMPACTION_ASK in json.dumps((each.get("messages") or [{}])[-1])
    ]
    # aimock answered every request: none was one it had no answer for.
    assert [status for _, status in sent if status != 200] == []
    # The turn read every page, each run ending as a run does, and its last answered.
    assert ends == ["RUN_FINISHED"] * (CALLS + 1)
    assert len(called) == CALLS, called
    # Claude Code's rule for Haiku 5.5: compaction at 367,000 on its 400K auto window, past the cliff.
    assert (rule.kind, rule.compact_at, rule.window) == ("compact", 367_000, 400_000)
    assert rule.compact_at > cliff
    # Claude Code compacted by itself, and only once the query reached the rule's compaction point
    # (within a page): never at the cliff.
    assert compactions, sizes
    assert min(compactions) >= rule.compact_at - RESULT_CHARS // 4, (compactions, sizes)
    first = sizes.index(compactions[0])
    assert all(size <= rule.compact_at for size in sizes[:first]), sizes
    # It went past the cliff with nothing compacted, and no request passed the rule's window.
    assert max(sizes[:first]) > cliff, sizes
    assert max(sizes) <= rule.window, sizes

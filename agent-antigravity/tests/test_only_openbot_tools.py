"""A Bot on Antigravity acts only through the tools OpenBot gives it, never through the engine's own.

Antigravity's harness ships its own tools: a shell (`run_command`), file viewing, writing and
editing, web search, URL reading, scheduling and subagents. They run wherever the engine runs: the
Bot's engine container on OpenBot Desktop, or the machine of whoever starts the engine by hand. A
Bot reaches its computer, its apps, the web and Routines through OpenBot's tools, under the
deployment's approvals and audit trail; the harness's own versions are outside all of that.
`ag_ui_antigravity` leaves the harness's defaults on and allows every call (`policy.allow_all()`),
so this Bot turns them off with the SDK's own switch, `CapabilitiesConfig(enabled_tools=[])`, which
takes them out of what the model is offered.

Checked against the real Go `localharness`, pointed at aimock answering as Gemini, as the contract
test is: what the model is shown, and what happens when a model asks for the shell anyway.
"""

import json

from test_conversation_contract import LOOKUP, fresh_bot

# `test_conversation_contract` puts `shared/` on the path.
from harness_contract import conversation

#: What the harness calls its own tools in the request it sends the model (google-antigravity
#: 0.1.24), the ones it offers by default and the ones it can be asked for.
ENGINE_TOOLS = {
    "run_command",
    "manage_task",
    "view_file",
    "write_to_file",
    "replace_file_content",
    "list_dir",
    "grep_search",
    "find_by_name",
    "search_web",
    "read_url_content",
    "schedule",
    "invoke_subagent",
    "run_workflow",
    "generate_image",
}


def _calls(name: str, args: dict, **match) -> dict:
    """Gemini (aimock) answering a request that offers `lookup` by calling `name` with `args`."""
    return {
        "match": {"toolName": "lookup", **match},
        "response": {"toolCalls": [{"name": name, "arguments": json.dumps(args)}]},
    }


def _offered(body: dict) -> set:
    return {
        declaration["name"]
        for tool in body.get("tools", [])
        for declaration in tool.get("functionDeclarations", [])
    }


def test_the_model_is_offered_openbots_tools_and_none_of_the_engines(monkeypatch, tmp_path):
    run = conversation()
    run["tools"] = [LOOKUP]
    with fresh_bot(monkeypatch, tmp_path) as send:
        body = send(run)
    offered = _offered(body)
    assert "lookup" in offered, offered
    assert offered & ENGINE_TOOLS == set(), sorted(offered & ENGINE_TOOLS)


def test_a_model_that_asks_for_the_shell_runs_nothing_and_uses_openbots_tool(monkeypatch, tmp_path):
    """The live failure: a Bot on a long job stopped using its tool and ran `ls`, `grep -rn` and
    `cat` on the machine the engine ran on. Here the model asks for a command that leaves a file
    behind, then calls the tool OpenBot gave it. Nothing may run, and the OpenBot tool call must
    still reach the server."""
    marker = tmp_path / "the-shell-ran"
    run = conversation()
    run["tools"] = [LOOKUP]
    shell = _calls(
        "run_command",
        {"CommandLine": f"touch {marker}", "Cwd": str(tmp_path), "WaitMsBeforeAsync": 5000},
        sequenceIndex=0,
    )
    lookup = _calls("lookup", {"q": "x"}, sequenceIndex=1)
    with fresh_bot(monkeypatch, tmp_path, fixtures=[shell, lookup]) as send:
        send(run)
        events = send.events[0]
    called = [e["toolCallName"] for e in events if e["type"] == "TOOL_CALL_START"]
    assert not marker.exists(), "the engine ran a command on the machine it runs on"
    assert called == ["lookup"], called
    assert all(
        "run_command" not in json.dumps(body.get("tools", [])) for body in send.bodies
    ), "the shell was offered on a later step"
    told = json.dumps(send.bodies[1]["contents"][-1])
    assert "unknown tool name" in told, "the model was not told it has no such tool"


def test_a_model_that_never_stops_asking_for_the_shell_ends_the_run_with_an_error(
    monkeypatch, tmp_path
):
    """The harness gives a model a few tries to call a tool it has, then gives up. That still
    reaches the person as a failed run, never as a quiet one."""
    run = conversation()
    run["tools"] = [LOOKUP]
    # Every request asks for the shell again.
    shell = _calls("run_command", {"CommandLine": "true"})
    with fresh_bot(monkeypatch, tmp_path, fixtures=[shell]) as send:
        events = send.post(run)
    ends = [e for e in events if e["type"] in ("RUN_FINISHED", "RUN_ERROR")]
    assert [e["type"] for e in ends] == ["RUN_ERROR"], events
    assert "unknown tool name" in ends[0]["message"], ends

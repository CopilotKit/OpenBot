"""OpenBot's screen guide, `how_do_i`, loads with the session; every other tool loads as it did.

FOUND IN THE END-TO-END TEST. Claude Code held `how_do_i` behind its `ToolSearch` like any app
action, so the model saw it only if it searched for it. Asked "Learn how I file my expenses by
watching me do it.", it never searched, and in 8 runs of 8 offered to watch in its own browser
instead of sending the person to the Recorder. Asked "Require everyone to sign in with SSO.", one run
in 8 searched, loaded the organization tools, and not the guide. The built-in engine sends
`how_do_i` on every step (`SETTINGS_IN_FRONT` in the server's tool-search.ts).

Real adapter, real AG-UI and SDK types: the `ag_ui` server's tools are read over the SDK's own
JSON-RPC bridge, as Claude Code reads them, and the full list of what loads upfront is compared.
"""

import asyncio
import sys
from pathlib import Path

from ag_ui.core import RunAgentInput
from claude_agent_sdk._internal.sdk_mcp_bridge import SdkMcpBridge

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src.adapter import ALWAYS_LOAD, _results_kept_inline

HOW_DO_I = "mcp__openbot-settings__how_do_i"

# OpenBot's own tools, as a run names them: not named after an app.
OWN = ["remember_personal_fact", "ask_person", "render_ui", "computer_navigate", "follow_up"]
# OpenBot settings' tools, named after the settings app, as the server sends them.
SETTINGS = [
    "mcp__openbot-settings__how_do_i",
    "mcp__openbot-settings__where_do_i_change",
    "mcp__openbot-settings__get_my_settings",
    "mcp__openbot-settings__update_my_settings",
    "mcp__openbot-settings__update_bot_apps",
    "mcp__openbot-settings__add_custom_mcp",
    "mcp__openbot-settings__get_organization_settings",
]
# An app's actions.
APPS = ["mcp__composio-slack__SLACK_SEND_MESSAGE", "mcp__composio-gmail__GMAIL_SEND_EMAIL"]


def run_input(names, messages=None):
    return RunAgentInput.model_validate(
        {
            "threadId": "thread-how-do-i",
            "runId": "run-how-do-i",
            "state": None,
            "messages": messages
            or [{"id": "u1", "role": "user", "content": "Learn how I file my expenses by watching me do it."}],
            "tools": [
                {"name": name, "description": name, "parameters": {"type": "object", "properties": {}}}
                for name in names
            ],
            "context": [],
            "forwardedProps": {},
        }
    )


def upfront(input_data):
    """The tools Claude Code is told to load with the session, read as it reads them."""

    async def listed():
        bridge = SdkMcpBridge("ag_ui", _results_kept_inline(input_data)["instance"])
        try:
            await bridge.handle(
                {
                    "jsonrpc": "2.0",
                    "id": 0,
                    "method": "initialize",
                    "params": {
                        "protocolVersion": "2025-06-18",
                        "capabilities": {},
                        "clientInfo": {"name": "claude-code", "version": "test"},
                    },
                }
            )
            await bridge.handle({"jsonrpc": "2.0", "method": "notifications/initialized"})
            answer = await bridge.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
        finally:
            await bridge.aclose()
        return answer["result"]["tools"]

    tools = asyncio.run(listed())
    assert {tool["name"] for tool in tools} == {tool.name for tool in input_data.tools}
    return {tool["name"] for tool in tools if (tool.get("_meta") or {}).get(ALWAYS_LOAD)}


def test_how_do_i_loads_upfront_and_every_other_tool_as_before():
    assert upfront(run_input(OWN + SETTINGS + APPS)) == set(OWN) | {HOW_DO_I}


def test_the_rules_for_the_rest_are_unchanged():
    # A conversation that already called an app action and another settings tool keeps both upfront,
    # as before, besides OpenBot's own tools and the guide.
    messages = [
        {"id": "u1", "role": "user", "content": "Post the update in #launch"},
        {
            "id": "a1",
            "role": "assistant",
            "content": "",
            "toolCalls": [
                {"id": "c1", "type": "function", "function": {"name": APPS[0], "arguments": "{}"}},
                {"id": "c2", "type": "function", "function": {"name": SETTINGS[1], "arguments": "{}"}},
            ],
        },
        {"id": "t1", "role": "tool", "toolCallId": "c1", "content": '{"ok":true}'},
        {"id": "t2", "role": "tool", "toolCallId": "c2", "content": '{"ok":true}'},
        {"id": "u2", "role": "user", "content": "and email it to Sam"},
    ]
    assert upfront(run_input(OWN + SETTINGS + APPS, messages)) == set(OWN) | {
        HOW_DO_I,
        APPS[0],
        SETTINGS[1],
    }


def test_a_run_without_the_guide_loads_nothing_extra():
    assert upfront(run_input(OWN + APPS)) == set(OWN)

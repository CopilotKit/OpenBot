import argparse
import base64
import ipaddress
import json
import os
import socket
import subprocess
import sys
import threading
import time
from copy import deepcopy
from pathlib import Path

import httpx
import pytest
import uvicorn
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from fastapi.responses import JSONResponse, StreamingResponse

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src import main


class FakeMessage:
    def model_dump(self):
        return {"role": "assistant", "content": "probe reply"}


class FakeChoice:
    message = FakeMessage()


class FakeCompletion:
    choices = [FakeChoice()]


def run_input(messages):
    return {
        "threadId": "thread-1",
        "runId": "run-1",
        "state": {},
        "messages": messages,
        "tools": [],
        "context": [],
        "forwardedProps": {},
    }


@pytest.mark.parametrize(
    ("provider", "model", "expected"),
    [
        (None, None, "openai/gpt-5.5"),
        ("", "", "openai/gpt-5.5"),
        ("   ", "gpt-4o", "openai/gpt-4o"),
        ("openai", "   ", "openai/gpt-5.5"),
        ("anthropic", "claude-3-5-sonnet-latest", "anthropic/claude-3-5-sonnet-latest"),
        ("custom-provider", "custom-model", "custom-provider/custom-model"),
        ("   ", "azure/gpt-4o", "openai/azure/gpt-4o"),
        ("anthropic", "openai/gpt-4o", "anthropic/openai/gpt-4o"),
        ("openai", "qwen/qwen3-8b", "openai/qwen/qwen3-8b"),
        ("", "openai/gpt-5.6-terra", "openai/openai/gpt-5.6-terra"),
        ("google", "gemini-3.8-flash", "gemini/gemini-3.8-flash"),
    ],
)
def test_model_normalizes_blank_provider_and_model_before_defaults(
    monkeypatch, provider, model, expected
):
    if provider is None:
        monkeypatch.delenv("BOT_PROVIDER", raising=False)
    else:
        monkeypatch.setenv("BOT_PROVIDER", provider)
    if model is None:
        monkeypatch.delenv("BOT_MODEL", raising=False)
    else:
        monkeypatch.setenv("BOT_MODEL", model)

    assert main._model() == expected


def test_blank_base_urls_are_dropped_and_real_ones_kept(monkeypatch):
    monkeypatch.setenv("OPENAI_BASE_URL", "")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "  https://gateway.example/anthropic  ")

    main._drop_blank_base_urls()

    assert "OPENAI_BASE_URL" not in os.environ
    assert os.environ["ANTHROPIC_BASE_URL"] == "https://gateway.example/anthropic"


@pytest.mark.parametrize(
    ("provider", "model", "client", "sent_as"),
    [
        # Models CrewAI has not heard of: it used to send these to LiteLLM, which offered no tools.
        ("openai", "gemini-3.8-flash", "OpenAICompletion", "gemini-3.8-flash"),
        ("openai", "qwen/qwen3-8b", "OpenAICompletion", "qwen/qwen3-8b"),
        ("openai", "gpt-5.5", "OpenAICompletion", "gpt-5.5"),
        ("anthropic", "claude-sonnet-5-5", "AnthropicCompletion", "claude-sonnet-5-5"),
        ("google", "gemini-3.8-flash", "GeminiCompletion", "gemini-3.8-flash"),
    ],
)
def test_the_model_runs_on_crewais_own_client_and_is_offered_tools(
    monkeypatch, provider, model, client, sent_as
):
    monkeypatch.setenv("BOT_PROVIDER", provider)
    monkeypatch.setenv("BOT_MODEL", model)
    for key in ("OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GOOGLE_API_KEY"):
        monkeypatch.setenv(key, "test-key")

    llm = main._llm()

    assert type(llm).__name__ == client
    assert llm.model == sent_as
    assert llm.supports_function_calling()


def test_a_tool_whose_name_crewai_changes_is_handed_back_under_the_servers_name():
    """CrewAI shows the model `showNote` as `show_note`, and the model calls it by that."""
    hand_back = main.HandBack()
    tools = main._caller_tools(
        [
            {"name": "showNote", "description": "Show a note.", "parameters": {"type": "object", "properties": {}}},
            {"name": "mcp__acme-wiki__search_pages", "parameters": {"type": "object", "properties": {}}},
            {"name": "show-note", "parameters": {"type": "object", "properties": {}}},
        ],
        hand_back,
    )
    assert [tool.name for tool in tools] == ["show_note", "mcp_acme_wiki_search_pages", "show_note_2"]
    assert [tool.caller_name for tool in tools] == ["showNote", "mcp__acme-wiki__search_pages", "show-note"]

    tools[0]._run()
    step = {
        "role": "assistant",
        "content": None,
        "tool_calls": [
            {"id": "call-1", "type": "function", "function": {"name": "show_note", "arguments": "{}"}},
            {"id": "call-2", "type": "function", "function": {"name": "mcp_acme_wiki_search_pages", "arguments": "{}"}},
            {"id": "call-3", "type": "function", "function": {"name": "show_note_2", "arguments": "{}"}},
        ],
    }

    calls = hand_back.calls([{"role": "user", "content": "Hi"}, step], tools)

    assert [(call["id"], call["function"]["name"]) for call in calls] == [
        ("call-1", "showNote"),
        ("call-2", "mcp__acme-wiki__search_pages"),
        ("call-3", "show-note"),
    ]


# The schemas OpenBot's own tools are sent with (zod's `toJSONSchema`, descriptions shortened):
# an artifact's `content` and a patch's `value` take any JSON, and an email field is marked so.
ARTIFACT_CREATE = {
    "name": "artifact_create",
    "description": "Make an artifact.",
    "parameters": {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "type": "object",
        "properties": {
            "kind": {"type": "string", "enum": ["document", "slides", "dashboard"]},
            "title": {"type": "string", "minLength": 1, "maxLength": 200},
            "content": {
                "type": "object",
                "propertyNames": {"type": "string"},
                "additionalProperties": {},
                "description": "The artifact's content, as its kind's own JSON document.",
            },
        },
        "required": ["kind", "title", "content"],
    },
}
ARTIFACT_PATCH = {
    "name": "artifact_patch",
    "description": "Change values inside an artifact with JSON Patch.",
    "parameters": {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "type": "object",
        "properties": {
            "id": {"type": "string", "minLength": 1, "maxLength": 64},
            "if_version": {"type": "integer", "minimum": 1},
            "operations": {
                "minItems": 1,
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "op": {"type": "string", "enum": ["add", "remove", "replace"]},
                        "path": {"type": "string"},
                        "value": {"description": "For add, replace and test, the value."},
                    },
                    "required": ["op", "path"],
                },
            },
        },
        "required": ["id", "if_version", "operations"],
    },
}
MANAGE_PEOPLE = {
    "name": "manage_people",
    "description": "Invite or remove a person.",
    "parameters": {
        "type": "object",
        "properties": {
            "action": {"type": "string", "enum": ["invite", "remove"]},
            "email": {"type": "string", "format": "email"},
        },
        "required": ["action", "email"],
    },
}
PLACE_PIN = {
    "name": "place_pin",
    "description": "Pin a place on the map.",
    "parameters": {
        "type": "object",
        "properties": {
            "point": {"type": "array", "items": [{"type": "number"}, {"type": "number"}], "additionalItems": False},
            "headers": {"type": "object", "additionalProperties": {"type": "string"}},
        },
        "required": ["point"],
    },
}
CALLER_SCHEMA_TOOLS = [ARTIFACT_CREATE, ARTIFACT_PATCH, MANAGE_PEOPLE, PLACE_PIN]


def assert_offered_as_written(by_name):
    """What the model is offered for each tool: open where the caller left it open, and readable."""
    content = by_name["artifact_create"]["properties"]["content"]
    assert content.get("additionalProperties") != False and "properties" not in content
    operation = by_name["artifact_patch"]["properties"]["operations"]["items"]
    assert operation["properties"]["value"] == {"description": "For add, replace and test, the value."}
    assert operation["required"] == ["op", "path"]
    assert by_name["manage_people"]["properties"]["email"] == {"type": "string"}
    point = by_name["place_pin"]["properties"]["point"]
    assert point == {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2}
    assert by_name["place_pin"]["properties"]["headers"]["additionalProperties"] == {"type": "string"}


@pytest.mark.parametrize(
    ("provider", "model", "api"),
    [
        # A model that needs the Responses API (`openai_api`, the rule every Bot shares: GPT-5.4 on,
        # and the `-pro` models) is asked there from its first call.
        ("openai", "gpt-5.5", "responses"),
        ("openai", "o3-pro", "responses"),
        ("openai", "gpt-4o", "completions"),
        ("anthropic", "claude-sonnet-5-5", None),
        ("google", "gemini-3.8-flash", None),
    ],
)
def test_a_callers_tools_are_offered_as_written_and_not_in_strict_mode(monkeypatch, provider, model, api):
    """Strict mode closes every object: an artifact's content could only ever be `{}`."""
    from crewai.utilities.agent_utils import setup_native_tools

    monkeypatch.setenv("BOT_PROVIDER", provider)
    monkeypatch.setenv("BOT_MODEL", model)
    for key in ("OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GOOGLE_API_KEY"):
        monkeypatch.setenv(key, "test-key")
    # Building the tools no longer fails on `format: email` (a package the image lacks) or a list
    # of `items`.
    tools = main._caller_tools(CALLER_SCHEMA_TOOLS, main.HandBack())
    schemas, _, _ = setup_native_tools(tools)
    llm = main._llm()
    if provider == "openai":
        assert llm.api == api

    if api == "responses":
        sent = llm._convert_tools_for_responses(schemas)
        assert all(tool["strict"] is False for tool in sent)
        offered = {tool["name"]: tool["parameters"] for tool in sent}
    elif provider == "openai":
        sent = llm._convert_tools_for_interference(schemas)
        assert all(tool["function"]["strict"] is False for tool in sent)
        offered = {tool["function"]["name"]: tool["function"]["parameters"] for tool in sent}
    elif provider == "anthropic":
        sent = llm._convert_tools_for_interference(schemas)
        assert all("strict" not in tool for tool in sent)
        offered = {tool["name"]: tool["input_schema"] for tool in sent}
    else:
        sent = llm._convert_tools_for_interference(schemas)
        offered = {
            tool.function_declarations[0].name: tool.function_declarations[0].parameters_json_schema
            for tool in sent
        }
    assert_offered_as_written(offered)


@pytest.mark.parametrize(
    ("message", "code", "moves"),
    [
        # OpenAI's wording now, for `gpt-5.3-codex`.
        (
            "This model is not supported in the v1/chat/completions endpoint. Use the v1/responses endpoint instead.",
            None,
            True,
        ),
        # The wording CrewAI already knew.
        ("This model is only supported in v1/responses and not in v1/chat/completions.", None, True),
        # A model that does not exist stays an error.
        ("The model `gpt-9` does not exist. Use the v1/responses endpoint instead.", "model_not_found", False),
    ],
)
def test_a_model_openai_serves_only_on_the_responses_api_is_moved_there(message, code, moves):
    from openai import NotFoundError

    request = httpx.Request("POST", "https://api.openai.com/v1/chat/completions")
    error = NotFoundError(
        message,
        response=httpx.Response(404, request=request),
        body={"error": {"message": message, "type": "invalid_request_error", "param": "model", "code": code}},
    )

    assert main.OpenAICompletion._is_responses_only_error(error) is moves


def test_crewais_own_tools_keep_strict_mode():
    """Only a caller's tool is offered as written; a tool a person adds to this file is not."""
    from crewai.tools import BaseTool
    from crewai.utilities.agent_utils import setup_native_tools

    class LookUp(BaseTool):
        name: str = "look_up"
        description: str = "Look a word up."

        def _run(self, word: str) -> str:
            return word

    [schema], _, _ = setup_native_tools([LookUp()])
    assert schema["function"]["strict"] is True
    assert schema["function"]["parameters"]["additionalProperties"] is False


def test_numbered_tool_names_stay_within_what_a_provider_takes():
    """Two long names that come out the same: the second's number keeps it under 64 characters."""
    long = "mcp__" + "a" * 70
    tools = main._caller_tools(
        [{"name": long}, {"name": long.replace("__", "--")}, {"name": long + "!"}], main.HandBack()
    )
    names = [tool.name for tool in tools]
    assert len(set(names)) == 3
    assert all(len(name) <= 64 for name in names)


def test_a_call_crewai_matched_by_its_sanitized_name_is_still_handed_back():
    """The model may call `showNote` by the server's name; CrewAI runs `show_note` for it."""
    hand_back = main.HandBack()
    tools = main._caller_tools([{"name": "showNote"}], hand_back)
    tools[0]._run()
    step = {
        "role": "assistant",
        "content": None,
        "tool_calls": [{"id": "call-1", "type": "function", "function": {"name": "showNote", "arguments": "{}"}}],
    }

    [call] = hand_back.calls([step], tools)

    assert (call["id"], call["function"]["name"]) == ("call-1", "showNote")


def test_a_turn_that_ran_a_callers_tool_never_replies_with_the_stand_in(monkeypatch):
    """When no call can be matched, the run fails rather than say "Handed to the caller to run."."""
    import asyncio
    from types import SimpleNamespace

    monkeypatch.setenv("OPENAI_API_KEY", "test-key")
    flow = main.OpenBotAgentFlow()
    flow.state.messages.append(main.OpenBotConversationMessage(id="u1", role="user", content="Hi"))
    flow.state.openbot_caller_tools = [{"name": "showNote"}]
    replies = []
    monkeypatch.setattr(flow, "_reply", lambda content, **fields: replies.append(content))

    async def kickoff_async(self, messages):
        for tool in self.tools:
            tool._run()
        step = {"role": "assistant", "content": None, "tool_calls": [
            {"id": "call-1", "type": "function", "function": {"name": "unknown_tool", "arguments": "{}"}}
        ]}
        return SimpleNamespace(messages=[step], raw=main.HANDED_BACK)

    monkeypatch.setattr(main.Agent, "kickoff_async", kickoff_async)

    with pytest.raises(RuntimeError, match="could not be handed back"):
        asyncio.run(flow.converse_turn())
    assert replies == []


def test_the_parts_of_crewai_and_ag_ui_crewai_this_bot_relies_on_are_there():
    """They are not published, so an upgrade that renames one fails here, not in a live run."""
    import inspect

    import crewai.events.event_listener as event_listener
    import crewai.flow.conversational_mixin as conversational_mixin
    import crewai.flow.runtime as flow_runtime
    from crewai.utilities import agent_utils

    for name in ("_conversation_streaming_enabled", "_emit_conversation_message_added"):
        assert callable(getattr(main.OpenBotAgentFlow, name, None)), name
    # Each flag, where CrewAI reads it: a reply already appended, a standalone Agent's events, and
    # no memory for a Flow that sets it.
    for module, name in (
        (conversational_mixin, "self._assistant_reply_appended"),
        (event_listener, 'getattr(source, "_standalone_agent", False)'),
        (flow_runtime, 'getattr(self, "_skip_auto_memory", False)'),
    ):
        assert name in inspect.getsource(module), name
    # CrewAI still builds an Agent's tool schemas through the module's own name, which main replaces.
    assert "convert_tools_to_openai_schema" in agent_utils.setup_native_tools.__code__.co_names
    assert agent_utils.convert_tools_to_openai_schema.__name__ == "_convert_tools_offering_callers_as_written"
    for name in ("crewai_prepare_inputs", "is_backend_tool_event"):
        assert hasattr(main.crewai_endpoint, name), name


def test_crewais_report_of_a_renamed_caller_tool_is_not_passed_on():
    """CrewAI reports a tool by the name the model called; a caller's tool is never reported."""
    from types import SimpleNamespace

    tools = main._caller_tools(
        [{"name": "showNote", "parameters": {"type": "object", "properties": {}}}], main.HandBack()
    )
    agent = main._agent(tools)
    report = SimpleNamespace(agent_id=agent.id, tool_name="show_note")

    with main._handing_back(agent, tools):
        assert main._is_caller_tool_event(report)
    assert not main._is_caller_tool_event(report)


def test_handed_back_arguments_leave_out_the_nulls_the_tool_did_not_ask_for():
    """CrewAI sends tools in strict mode, so the model writes `null` for every optional field."""
    [tool] = main._caller_tools(
        [
            {
                "name": "search",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": {"type": "string"},
                        "limit": {"type": "integer"},
                        "cursor": {"type": ["string", "null"]},
                        "filter": {
                            "type": "object",
                            "properties": {"tag": {"type": "string"}, "since": {"type": "string"}},
                            "required": ["tag"],
                        },
                        "owner": {"anyOf": [{"type": "string"}, {"type": "null"}]},
                        "note": {"type": "string"},
                    },
                    "required": ["query", "note"],
                },
            }
        ],
        main.HandBack(),
    )

    arguments = tool.arguments_for_caller(
        '{"query": "q", "limit": null, "cursor": null, "filter": {"tag": "t", "since": null},'
        ' "owner": null, "note": null}'
    )

    # Optional and not nullable: left out. Nullable, or required: as the model said.
    assert json.loads(arguments) == {
        "query": "q",
        "cursor": None,
        "filter": {"tag": "t"},
        "owner": None,
        "note": None,
    }
    # Nothing to leave out: the model's own text, as it wrote it.
    assert tool.arguments_for_caller('{"query":"q","note":"n"}') == '{"query":"q","note":"n"}'


def test_a_developer_message_is_an_instruction_and_not_a_turn_of_the_session():
    """CrewAI's session message has no `developer` role, and seeding one refused the whole run."""
    from ag_ui.core import DeveloperMessage, UserMessage

    inputs = main.crewai_endpoint.crewai_prepare_inputs(
        state={},
        messages=[
            DeveloperMessage(id="d1", role="developer", content="Answer in French."),
            UserMessage(id="u1", role="user", content="Hello"),
        ],
        tools=[],
        context=[],
        forwarded_props={},
    )
    state = main.OpenBotConversationState.model_validate(
        {
            "messages": [
                {"id": "d1", "role": "developer", "content": "Answer in French."},
                {"id": "u1", "role": "user", "content": "Hello"},
            ]
        }
    )

    assert inputs[main.INSTRUCTIONS_KEY] == [{"after": None, "content": "Answer in French."}]
    assert [message.role for message in state.messages] == ["user"]


def test_the_model_s_words_in_a_step_that_called_tools_are_kept():
    """CrewAI keeps such a step with no content; its streamed words are what the person hears."""
    from types import SimpleNamespace

    from crewai.events.types.llm_events import LLMStreamChunkEvent

    tools = main._caller_tools([{"name": "read_record", "parameters": {"type": "object"}}], main.HandBack())
    agent = main._agent(tools)

    def chunk(text, call_id, agent_id=agent.id, tool_call=None):
        return SimpleNamespace(agent_id=agent_id, call_id=call_id, chunk=text, tool_call=tool_call)

    words = main.StepWords(agent)
    for event in [
        chunk("Thinking", "call-a"),
        chunk("Ten records read", "call-b"),
        chunk("; two are overdue.", "call-b"),
        chunk('{"id"', "call-b", tool_call=object()),
        chunk("Not this Agent's.", "call-c", agent_id="another"),
    ]:
        words.heard(None, event)

    assert words.last_said() == "Ten records read; two are overdue."
    assert main.StepWords(agent).last_said() is None
    # What the words are told apart by, on the event CrewAI sends.
    assert {"call_id", "chunk", "tool_call", "agent_id"} <= set(LLMStreamChunkEvent.model_fields)


def test_gemini_s_own_signature_goes_out_on_the_call_and_comes_back_with_it():
    """CrewAI's Gemini client keeps Gemini's parts, signature included, beside the calls."""
    from google.genai import types

    signature = b"gemini-signature-1"
    step = {
        "role": "assistant",
        "content": None,
        "tool_calls": [
            {"id": "call-1", "type": "function", "function": {"name": "look_up_order", "arguments": "{}"}},
        ],
        "raw_tool_call_parts": [
            types.Part(
                function_call=types.FunctionCall(name="look_up_order", args={}),
                thought_signature=signature,
            )
        ],
    }
    [sealed] = main._thought_signatures(step)
    assert sealed == base64.b64encode(signature).decode()

    # Back in the thread as the call's `encryptedValue`: Gemini gets its own signature, and a call
    # with none (or one that is not base64) gets Google's placeholder.
    back = main._message_dict(
        {
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {**step["tool_calls"][0], "encrypted_value": sealed},
                {"id": "call-2", "type": "function", "function": {"name": "look_up_order", "arguments": "{}"}},
                {"id": "call-3", "type": "function", "function": {"name": "x", "arguments": "{}"}, "encryptedValue": "%%"},
            ],
        }
    )
    [shaped] = main._for_provider([back], "google")
    assert [part.thought_signature for part in shaped["raw_tool_call_parts"]] == [
        signature,
        main.GEMINI_UNSIGNED_CALL,
        main.GEMINI_UNSIGNED_CALL,
    ]
    # Never sent as a field of its own, to Gemini or to anyone else.
    for sent in (main._signed_calls([shaped], "gemini/gemini-3.8-flash"), main._signed_calls([back], "openai/gpt-5.5")):
        assert all(main.SIGNATURE_KEY not in call for call in sent[0]["tool_calls"])


def test_session_messages_are_projected_to_provider_fields_without_mutating_state():
    """What the Agent is given is what a strict provider accepts; the session keeps the rest."""
    original_messages = [
        {
            "id": "system-1",
            "role": "system",
            "content": "System instructions",
            "metadata": {"transport": "ag-ui"},
        },
        {
            "id": "user-1",
            "role": "user",
            "content": [
                {"type": "text", "text": "What is in this image?"},
                {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}},
            ],
            "name": "user_name",
            "subagent_run_id": "run-user",
        },
        {
            "id": "assistant-1",
            "role": "assistant",
            "name": "assistant_name",
            "tool_calls": [
                {
                    "id": "call-1",
                    "type": "function",
                    "function": {"name": "lookup", "arguments": "{\"q\":\"x\"}"},
                    "metadata": {"ui": True},
                }
            ],
            "metadata": {"transport": "ag-ui"},
        },
        {
            "id": "tool-1",
            "role": "tool",
            "content": "Tool result",
            "tool_call_id": "call-1",
            "error": None,
            "metadata": {"transport": "ag-ui"},
        },
    ]
    state_messages = deepcopy(original_messages)

    projected = [main._message_dict(message) for message in state_messages]

    assert projected == [
        None,
        {
            "role": "user",
            "content": [
                {"type": "text", "text": "What is in this image?"},
                {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}},
            ],
            "name": "user_name",
        },
        {
            "role": "assistant",
            "content": None,
            "name": "assistant_name",
            "tool_calls": [
                {
                    "id": "call-1",
                    "type": "function",
                    "function": {"name": "lookup", "arguments": "{\"q\":\"x\"}"},
                }
            ],
        },
        {
            "role": "tool",
            "content": "Tool result",
            "tool_call_id": "call-1",
        },
    ]
    assert state_messages == original_messages


def test_every_system_message_of_the_run_is_kept_for_the_agent():
    """ag-ui-crewai's conversational path drops system messages; the Bot's role is among them."""
    from ag_ui.core import SystemMessage, UserMessage

    inputs = main.crewai_endpoint.crewai_prepare_inputs(
        state={},
        messages=[
            SystemMessage(id="standing-role:bot", role="system", content="You are Ada."),
            SystemMessage(id="granted-tools:bot", role="system", content="You hold: notes."),
            UserMessage(id="u1", role="user", content="Hello"),
            SystemMessage(id="note-1", role="system", content="The person is away until Monday."),
            UserMessage(id="u2", role="user", content="Any news?"),
        ],
        tools=[],
        context=[],
        forwarded_props={},
    )

    assert inputs[main.INSTRUCTIONS_KEY] == [
        {"after": None, "content": "You are Ada."},
        {"after": None, "content": "You hold: notes."},
        {"after": "u1", "content": "The person is away until Monday."},
    ]
    assert inputs[main.CALLER_TOOLS_KEY] == []


def test_a_system_message_from_the_middle_of_the_thread_stays_where_it_was():
    """The role leads; a note the server added between two turns follows the turn it followed."""
    messages = [
        {"id": "u1", "role": "user", "content": "Hello"},
        {"id": "a1", "role": "assistant", "content": "Hi."},
        {"id": "u2", "role": "user", "content": "Any news?"},
        # The turn CrewAI appends itself carries no id.
        {"role": "user", "content": "And the plan?"},
    ]
    instructions = [
        {"after": None, "content": "You are Ada."},
        {"after": "a1", "content": "The person is away until Monday."},
        {"after": "not-in-the-session", "content": "You hold: notes."},
    ]

    placed = main._with_instructions(messages, instructions)

    assert [(m["role"], m["content"]) for m in placed] == [
        ("system", "You are Ada."),
        ("system", "You hold: notes."),
        ("user", "Hello"),
        ("assistant", "Hi."),
        ("system", "The person is away until Monday."),
        ("user", "Any news?"),
        ("user", "And the plan?"),
    ]


def test_tool_results_name_the_tool_they_answer():
    """Gemini refuses a function response without the function's name; AG-UI sends only the id."""
    conversation = [
        {"role": "user", "content": "Weather in Lisbon and Rome?"},
        {
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {"id": "call-1", "type": "function", "function": {"name": "get_weather", "arguments": "{}"}},
                {"id": "call-2", "type": "function", "function": {"name": "show_note", "arguments": "{}"}},
            ],
        },
        {"role": "tool", "tool_call_id": "call-2", "content": "shown"},
        {"role": "tool", "tool_call_id": "call-1", "content": "sunny", "name": "kept"},
        {"role": "tool", "tool_call_id": "call-unknown", "content": "?"},
    ]
    original = deepcopy(conversation)

    named = main._with_tool_names(conversation)

    assert [m.get("name") for m in named[2:]] == ["show_note", "kept", None]
    assert conversation == original


def test_gemini_gets_its_own_image_parts_and_unsigned_tool_calls():
    """CrewAI's Gemini client drops `image_url` parts, and Gemini 3 refuses an unsigned call."""
    conversation = [
        {
            "role": "user",
            "content": [
                {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}},
                {"type": "image_url", "image_url": {"url": "https://example.com/files/cat.jpg?x=1"}},
                {"type": "text", "text": "What is this?"},
            ],
        },
        {
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {"id": "call-1", "type": "function", "function": {"name": "get_weather", "arguments": '{"city": "Lisbon"}'}},
            ],
        },
        {"role": "tool", "tool_call_id": "call-1", "content": "sunny"},
    ]

    # Only Gemini's: a strict OpenAI-compatible server refuses a named tool message.
    assert main._for_provider(conversation, "openai") is conversation
    assert main._for_provider(conversation, "anthropic") is conversation
    shaped = main._for_provider(conversation, "google")

    assert shaped[0]["content"] == [
        {"inlineData": {"mimeType": "image/png", "data": "AAAA"}},
        {"fileData": {"fileUri": "https://example.com/files/cat.jpg?x=1", "mimeType": "image/jpeg"}},
        {"type": "text", "text": "What is this?"},
    ]
    [part] = shaped[1]["raw_tool_call_parts"]
    assert part.function_call.name == "get_weather"
    assert part.function_call.args == {"city": "Lisbon"}
    assert part.thought_signature == main.GEMINI_UNSIGNED_CALL
    assert shaped[2] == {**conversation[2], "name": "get_weather"}
    assert "raw_tool_call_parts" not in conversation[1]
    assert "name" not in conversation[2]


def test_messages_appended_after_validation_serialize_without_a_warning():
    """A live run appends the user message as a dict and CrewAI appends its base message class.

    CrewAI serializes the state on every step, and each of those used to log pydantic's
    "serialized value may not be as expected" on every run.
    """
    import warnings

    from crewai.flow.conversational import ConversationMessage

    state = main.OpenBotConversationState()
    # Appended the way a run appends them: in place, past validation.
    session: list = state.messages
    session.append({"role": "user", "content": "Hello", "metadata": {}, "id": "u1"})
    session.append(ConversationMessage(role="assistant", content="Hi"))
    session.append({"role": "assistant", "tool_calls": [], "id": "a2"})

    with warnings.catch_warnings():
        warnings.simplefilter("error")
        dumped = state.model_dump(mode="json")
        copied = state.model_copy(deep=True).model_dump()

    assert [(m["role"], m["content"], m["id"]) for m in dumped["messages"]] == [
        ("user", "Hello", "u1"),
        ("assistant", "Hi", None),
        ("assistant", None, "a2"),
    ]
    assert copied["messages"] == dumped["messages"]
    # Serializing does not rewrite the session's own list.
    assert isinstance(state.messages[0], dict)


def isolated_environment(directory):
    directory.mkdir(parents=True, exist_ok=True)
    inherited = (
        "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "CODEX_HOME",
        "PATH", "LANG", "SYSTEMROOT", "WINDIR",
    )
    environment = {name: os.environ[name] for name in inherited if name in os.environ}
    environment.update(
        MANAGED_AGENT_TOKEN="synthetic-openbot-token",
        OPENAI_API_KEY="sk-synthetic-openbot-key",
        OTEL_SDK_DISABLED="true",
        CREWAI_DISABLE_TELEMETRY="true",
        CREWAI_DISABLE_TRACKING="true",
        CREWAI_TELEMETRY_DISABLED="true",
        CREWAI_STORAGE_DIR=str(directory / "crewai"),
        LITELLM_LOCAL_MODEL_COST_MAP="True",
        PYTHONPYCACHEPREFIX=str(directory / "pycache"),
        TMPDIR=str(directory),
    )
    return environment


def prohibit_external_connections(event, arguments):
    if event == "socket.getaddrinfo":
        host = arguments[0]
    elif event in ("socket.connect", "socket.sendto"):
        address = arguments[1]
        if not isinstance(address, tuple):
            raise RuntimeError("Only loopback TCP/IP is allowed in this proof")
        host = address[0]
    else:
        return
    if host != "localhost" and not ipaddress.ip_address(host).is_loopback:
        raise RuntimeError("External network access is prohibited in this proof")


def free_loopback_socket():
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    return listener


def start_loopback_app(app):
    listener = free_loopback_socket()
    port = listener.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, log_level="error", lifespan="off"))
    thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]})
    thread.start()
    deadline = time.monotonic() + 10
    while not server.started and thread.is_alive() and time.monotonic() < deadline:
        time.sleep(0.01)
    assert server.started, "loopback server did not start"
    return server, thread, f"http://127.0.0.1:{port}"


def stop_loopback_server(server, thread):
    server.should_exit = True
    thread.join(timeout=10)
    assert not thread.is_alive(), "loopback server did not stop"


def as_stream(completion):
    """A Chat Completions answer as the SSE stream a streamed request gets."""
    message = completion["choices"][0]["message"]
    delta = {key: value for key, value in message.items() if value is not None}
    for index, call in enumerate(delta.get("tool_calls") or []):
        call["index"] = index
    base = {
        "id": completion["id"],
        "object": "chat.completion.chunk",
        "created": completion["created"],
        "model": completion["model"],
    }
    chunks = [
        {**base, "choices": [{"index": 0, "delta": delta, "finish_reason": None}]},
        {
            **base,
            "choices": [
                {"index": 0, "delta": {}, "finish_reason": completion["choices"][0]["finish_reason"]}
            ],
        },
        {**base, "choices": [], "usage": completion["usage"]},
    ]

    async def stream():
        for chunk in chunks:
            yield f"data: {json.dumps(chunk)}\n\n"
        yield "data: [DONE]\n\n"

    return StreamingResponse(stream(), media_type="text/event-stream")


def loopback_openai_receiver(records, strict_messages=False):
    app = FastAPI()

    @app.post("/chat/completions")
    async def chat_completions(request: Request):
        body = await request.json()
        completion = answer(body, request.headers)
        if isinstance(completion, dict) and body.get("stream"):
            return as_stream(completion)
        return completion

    def answer(body, headers):
        records.append(
            {
                "model": body.get("model"),
                "messages": body.get("messages"),
                "tools": body.get("tools"),
                "authorization": headers.get("authorization"),
            }
        )
        if not body.get("model"):
            return JSONResponse({"error": {"message": "empty model rejected"}}, status_code=400)
        if strict_messages:
            allowed = {
                "system": {"role", "content", "name"},
                "user": {"role", "content", "name"},
                "assistant": {
                    "role",
                    "audio",
                    "content",
                    "function_call",
                    "name",
                    "refusal",
                    "tool_calls",
                },
                "tool": {"role", "content", "tool_call_id"},
            }
            for index, message in enumerate(body.get("messages") or []):
                role = message.get("role")
                extra = sorted(set(message) - allowed.get(role, set()))
                if extra:
                    return JSONResponse(
                        {
                            "error": {
                                "message": f"message {index} role {role} had unsupported fields: {extra}"
                            }
                        },
                        status_code=400,
                    )
                for tool_call in message.get("tool_calls") or []:
                    extra_tool_call = sorted(set(tool_call) - {"id", "type", "function"})
                    if extra_tool_call:
                        return JSONResponse(
                            {
                                "error": {
                                    "message": (
                                        f"message {index} tool call had unsupported fields: "
                                        f"{extra_tool_call}"
                                    )
                                }
                            },
                            status_code=400,
                        )
        if provider_tool_shapes(body.get("tools")) == [show_note_shape()] and not any(
            message.get("role") == "tool" for message in body.get("messages") or []
        ):
            return {
                "id": "chatcmpl-openbot-loopback-tool-call",
                "object": "chat.completion",
                "created": 1,
                "model": body["model"],
                "choices": [
                    {
                        "index": 0,
                        "message": {
                            "role": "assistant",
                            "content": None,
                            "tool_calls": [
                                {
                                    "id": "call_show_note_1",
                                    "type": "function",
                                    "function": {
                                        "name": "show_note",
                                        "arguments": "{\"title\":\"Quarterly plan\"}",
                                    },
                                }
                            ],
                        },
                        "finish_reason": "tool_calls",
                    }
                ],
                "usage": {
                    "prompt_tokens": 1,
                    "completion_tokens": 1,
                    "total_tokens": 2,
                },
            }
        if any(message.get("role") == "tool" for message in body.get("messages") or []):
            return {
                "id": "chatcmpl-openbot-loopback-tool-result",
                "object": "chat.completion",
                "created": 1,
                "model": body["model"],
                "choices": [
                    {
                        "index": 0,
                        "message": {
                            "role": "assistant",
                            "content": "Saved note Quarterly plan.",
                        },
                        "finish_reason": "stop",
                    }
                ],
                "usage": {
                    "prompt_tokens": 1,
                    "completion_tokens": 1,
                    "total_tokens": 2,
                },
            }
        return {
            "id": "chatcmpl-openbot-loopback",
            "object": "chat.completion",
            "created": 1,
            "model": body["model"],
            "choices": [
                {
                    "index": 0,
                    "message": {
                        "role": "assistant",
                        "content": "loopback response",
                    },
                    "finish_reason": "stop",
                }
            ],
            "usage": {
                "prompt_tokens": 1,
                "completion_tokens": 1,
                "total_tokens": 2,
            },
        }

    return app


def show_note_agui_tool():
    return {
        "name": "show_note",
        "description": "Show a note title to the caller.",
        "parameters": {
            "type": "object",
            "properties": {
                "title": {
                    "type": "string",
                    "description": "Title to show.",
                }
            },
            "required": ["title"],
            "additionalProperties": False,
        },
    }


def show_note_provider_tool():
    return {
        "type": "function",
        "function": show_note_agui_tool(),
    }


def agui_events(response_text):
    events = []
    for line in response_text.splitlines():
        if line.startswith("data: "):
            events.append(json.loads(line.removeprefix("data: ")))
    return events


def run_loopback_proof(proof_case, output):
    sys.addaudithook(prohibit_external_connections)
    provider, model, expected_provider_model, expected_receiver_model = {
        "blank-provider": ("   ", "gpt-4o", "openai/gpt-4o", "gpt-4o"),
        "blank-model": ("openai", "   ", "openai/gpt-5.5", "gpt-5.5"),
        "strict-projection": ("openai", "gpt-4o", "openai/gpt-4o", "gpt-4o"),
        "caller-tool": ("openai", "gpt-4o", "openai/gpt-4o", "gpt-4o"),
        "caller-schemas": ("openai", "gpt-4o", "openai/gpt-4o", "gpt-4o"),
        "system-in-place": ("openai", "gpt-4o", "openai/gpt-4o", "gpt-4o"),
        "app-note": ("openai", "gpt-4o", "openai/gpt-4o", "gpt-4o"),
        "namespaced-model": (
            "openai",
            "qwen/qwen3-8b",
            "openai/qwen/qwen3-8b",
            "qwen/qwen3-8b",
        ),
        "gateway-model": (
            "openai",
            "openai/gpt-5.6-terra",
            "openai/openai/gpt-5.6-terra",
            "openai/gpt-5.6-terra",
        ),
    }[proof_case]
    os.environ["BOT_PROVIDER"] = provider
    os.environ["BOT_MODEL"] = model
    # These cases are about the model's name reaching the endpoint, which they check on Chat
    # Completions: the operator's choice of API for every model (`openai_api`), since GPT-5.4 and
    # later are otherwise asked on the Responses API.
    if proof_case in ("blank-model", "gateway-model"):
        os.environ["COPILOTKIT_OPENAI_API"] = "chat"

    records = []
    receiver, receiver_thread, base_url = start_loopback_app(
        loopback_openai_receiver(records, strict_messages=proof_case == "strict-projection")
    )
    os.environ["OPENAI_BASE_URL"] = base_url
    os.environ["OPENAI_API_BASE"] = base_url
    harness, harness_thread, harness_url = start_loopback_app(main.app)
    try:
        with httpx.Client(base_url=harness_url, timeout=20, trust_env=False) as client:
            response = client.post(
                "/",
                headers={main.TOKEN_HEADER: "synthetic-openbot-token"},
                json={
                    **run_input(
                        strict_projection_messages()
                        if proof_case == "strict-projection"
                        else mid_thread_system_messages()
                        if proof_case == "system-in-place"
                        else app_note_messages()
                        if proof_case == "app-note"
                        else basic_messages()
                    ),
                    "tools": [show_note_agui_tool()]
                    if proof_case == "caller-tool"
                    else CALLER_SCHEMA_TOOLS
                    if proof_case == "caller-schemas"
                    else [],
                },
            )
            if proof_case == "caller-tool":
                first_events = agui_events(response.text)
                first_snapshot = [
                    event.get("messages")
                    for event in first_events
                    if event.get("type") == "MESSAGES_SNAPSHOT"
                ][-1]
                tool_call = first_snapshot[-1]["toolCalls"][0]
                second_response = client.post(
                    "/",
                    headers={main.TOKEN_HEADER: "synthetic-openbot-token"},
                    json={
                        **run_input(
                            [
                                *basic_messages(),
                                {
                                    "id": first_snapshot[-1]["id"],
                                    "role": "assistant",
                                    "content": None,
                                    "tool_calls": [
                                        {
                                            "id": tool_call["id"],
                                            "type": "function",
                                            "function": {
                                                "name": tool_call["function"]["name"],
                                                "arguments": tool_call["function"]["arguments"],
                                            },
                                        }
                                    ],
                                },
                                {
                                    "id": "tool-result-1",
                                    "role": "tool",
                                    "content": "{\"ok\":true}",
                                    "tool_call_id": tool_call["id"],
                                },
                            ]
                        ),
                        "runId": "run-2",
                        "tools": [show_note_agui_tool()],
                    },
                )
            else:
                first_events = []
                first_snapshot = []
                tool_call = None
                second_response = None
        events = agui_events(response.text)
        second_events = agui_events(second_response.text) if second_response else []
        result = {
            "proofCase": proof_case,
            "statusCode": response.status_code,
            "secondStatusCode": second_response.status_code if second_response else None,
            "normalizedModel": main._model(),
            "receiverRecords": records,
            "eventTypes": [event.get("type") for event in events],
            "secondEventTypes": [event.get("type") for event in second_events],
            "decodedToolCall": tool_call,
            "messagesSnapshots": [
                event.get("messages")
                for event in events
                if event.get("type") == "MESSAGES_SNAPSHOT"
            ],
            "runFinished": any(event.get("type") == "RUN_FINISHED" for event in events),
            "runError": any(event.get("type") == "RUN_ERROR" for event in events),
            "teardown": "pending",
        }
    finally:
        stop_loopback_server(harness, harness_thread)
        stop_loopback_server(receiver, receiver_thread)

    result["teardown"] = "stopped"
    output.write_text(json.dumps(result, indent=2, sort_keys=True) + "\n")
    assert result["statusCode"] == 200, result
    assert result["normalizedModel"] == expected_provider_model, result
    assert result["runFinished"], result
    assert not result["runError"], result
    assert len(records) == (2 if proof_case == "caller-tool" else 1), result
    assert all(record["model"] == expected_receiver_model for record in records), result
    # CrewAI's own system prompt for the Agent, then the Bot's role as the server sent it.
    assert records[0]["messages"][0]["role"] == "system", result
    assert records[0]["messages"][1] == {
        "role": "system",
        "content": "You are Ada, a Bot-specific finance analyst.",
    }, result
    if proof_case == "caller-tool":
        assert provider_tool_shapes(records[0]["tools"]) == [show_note_shape()], result
        # Handed back, not run: no result on the wire and none in the thread, and the one call the
        # snapshot asks for is the model's own.
        assert "TOOL_CALL_RESULT" not in result["eventTypes"], result
        assert "TOOL_CALL_START" not in result["eventTypes"], result
        first_snapshot = result["messagesSnapshots"][-1]
        assert not [m for m in first_snapshot if m["role"] == "tool"], result
        assert [call["id"] for m in first_snapshot for call in m.get("toolCalls") or []] == [
            "call_show_note_1"
        ], result
        assert result["decodedToolCall"] == {
            "id": "call_show_note_1",
            "type": "function",
            "function": {
                "name": "show_note",
                "arguments": "{\"title\":\"Quarterly plan\"}",
            },
        }, result
        assert result["secondStatusCode"] == 200, result
        assert "RUN_FINISHED" in result["secondEventTypes"], result
        assert provider_tool_shapes(records[1]["tools"]) == [show_note_shape()], result
        assert without_empty_content(records[1]["messages"][-2:]) == [
            {
                "role": "assistant",
                "tool_calls": [
                    {
                        "id": "call_show_note_1",
                        "type": "function",
                        "function": {
                            "name": "show_note",
                            "arguments": "{\"title\":\"Quarterly plan\"}",
                        },
                    }
                ],
            },
            {
                "role": "tool",
                "content": "{\"ok\":true}",
                "tool_call_id": "call_show_note_1",
            },
        ], result
        assert result["messagesSnapshots"][-1][-1]["toolCalls"][0]["id"] == "call_show_note_1"
    elif proof_case == "caller-schemas":
        # The run answers (before, building the tools failed it), and each tool is offered as the
        # caller wrote it, not in strict mode.
        assert all(tool["function"]["strict"] is False for tool in records[0]["tools"]), result
        assert_offered_as_written(
            {tool["function"]["name"]: tool["function"]["parameters"] for tool in records[0]["tools"]}
        )
    elif proof_case == "system-in-place":
        assert [(m["role"], m.get("content")) for m in records[0]["messages"][1:]] == [
            ("system", "You are Ada, a Bot-specific finance analyst."),
            # The earlier request as CrewAI sent it when it was the turn's request, so the
            # conversation repeats as it was sent (`_requests_as_sent`).
            ("user", "\nCurrent Task: What should I review first?\n\nProvide your complete response:"),
            ("assistant", "The ledger."),
            ("system", "The ledger was closed at noon."),
            # The newest, as CrewAI makes it the turn's request.
            ("user", "\nCurrent Task: And after that?\n\nProvide your complete response:"),
        ], result
    elif proof_case == "app-note":
        # A note OpenBot added after the person's request (shared/app_note.py) is never the turn's
        # task: the person's request is, and the note follows it, marked as OpenBot's, unframed.
        assert [(m["role"], m.get("content")) for m in records[0]["messages"][1:]] == [
            ("system", "You are Ada, a Bot-specific finance analyst."),
            ("user", "\nCurrent Task: What should I review first?\n\nProvide your complete response:"),
            ("assistant", "The ledger."),
            ("user", "\nCurrent Task: And after that?\n\nProvide your complete response:"),
            ("user", "<system-reminder>\nSay a line about where you are.\n</system-reminder>"),
        ], result
    elif proof_case == "strict-projection":
        assert_provider_messages_are_projected(records[0]["messages"])
        # The picture reaches the model, just before the question CrewAI makes the request.
        assert records[0]["messages"][2] == {
            "role": "user",
            "content": [
                {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}},
            ],
            "name": "analyst",
        }, result
        assert records[0]["messages"][3]["role"] == "user", result
        assert "What should I review first?" in records[0]["messages"][3]["content"], result
        assert without_empty_content(records[0]["messages"][4:]) == [
            {
                "role": "assistant",
                "tool_calls": [
                    {
                        "id": "call-1",
                        "type": "function",
                        "function": {"name": "lookup", "arguments": "{\"symbol\":\"ACME\"}"},
                    }
                ],
            },
            {"role": "tool", "content": "Synthetic result", "tool_call_id": "call-1"},
        ], result
        # Every message of the thread keeps the id it arrived under, so the snapshot replaces the
        # client's copies instead of adding the thread again under new ones. It carries no system
        # message, which leaves the client's as they are.
        snapshot = result["messagesSnapshots"][-1]
        assert [message["id"] for message in snapshot[:3]] == [
            "user-1",
            "assistant-1",
            "tool-1",
        ], result
        assert not [message for message in snapshot if message["role"] == "system"], result
        assert snapshot[1]["toolCalls"][0]["id"] == "call-1", result
        assert snapshot[2]["toolCallId"] == "call-1", result
    else:
        assert records[0]["messages"][2]["role"] == "user", result
        assert "What should I review first?" in records[0]["messages"][2]["content"], result


def without_empty_content(messages):
    """CrewAI sends `content: null` on a message that only calls tools; the old harness left it out."""
    return [
        {key: value for key, value in message.items() if not (key == "content" and value is None)}
        for message in messages
    ]


def show_note_shape():
    return {
        "name": "show_note",
        "properties": {"title"},
        "required": ["title"],
    }


def provider_tool_shapes(tools):
    """The tools the model was offered, by what matters: CrewAI writes its own schema around them."""
    return [
        {
            "name": tool["function"]["name"],
            "properties": set(tool["function"]["parameters"]["properties"]),
            "required": tool["function"]["parameters"].get("required"),
        }
        for tool in tools or []
    ]


def basic_messages():
    return [
        {
            "id": "system-1",
            "role": "system",
            "content": "You are Ada, a Bot-specific finance analyst.",
        },
        {
            "id": "user-1",
            "role": "user",
            "content": "What should I review first?",
        },
    ]


def mid_thread_system_messages():
    return [
        *basic_messages(),
        {"id": "assistant-1", "role": "assistant", "content": "The ledger."},
        {"id": "note-1", "role": "system", "content": "The ledger was closed at noon."},
        {"id": "user-2", "role": "user", "content": "And after that?"},
    ]


def app_note_messages():
    """A thread that ends on a note OpenBot added after the person's request, marked by its id as
    the server marks a progress reminder."""
    return [
        *basic_messages(),
        {"id": "assistant-1", "role": "assistant", "content": "The ledger."},
        {"id": "user-2", "role": "user", "content": "And after that?"},
        {
            "id": "openbot-send-back:progress:t1",
            "role": "user",
            "content": "Say a line about where you are.",
        },
    ]


def strict_projection_messages():
    return [
        basic_messages()[0],
        {
            "id": "user-1",
            "role": "user",
            "content": [
                {"type": "text", "text": "What should I review first?"},
                {
                    "type": "image",
                    "source": {
                        "type": "url",
                        "value": "data:image/png;base64,AAAA",
                        "mime_type": "image/png",
                    },
                },
            ],
            "name": "analyst",
            "metadata": {"client": "ag-ui"},
            "subagent_run_id": "run-user",
        },
        {
            "id": "assistant-1",
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {
                    "id": "call-1",
                    "type": "function",
                    "function": {"name": "lookup", "arguments": "{\"symbol\":\"ACME\"}"},
                    "metadata": {"client": "ag-ui"},
                }
            ],
            "metadata": {"client": "ag-ui"},
        },
        {
            "id": "tool-1",
            "role": "tool",
            "content": "Synthetic result",
            "tool_call_id": "call-1",
            "metadata": {"client": "ag-ui"},
            "error": None,
        },
    ]


def assert_provider_messages_are_projected(messages):
    allowed = {
        "system": {"role", "content", "name"},
        "user": {"role", "content", "name"},
        "assistant": {
            "role",
            "audio",
            "content",
            "function_call",
            "name",
            "refusal",
            "tool_calls",
        },
        "tool": {"role", "content", "tool_call_id"},
    }
    for message in messages:
        assert set(message) <= allowed[message["role"]]
        assert "id" not in message
        assert "metadata" not in message
        for tool_call in message.get("tool_calls") or []:
            assert set(tool_call) <= {"id", "type", "function"}
            assert tool_call["id"] == "call-1"


@pytest.mark.parametrize(
    "proof_case",
    [
        "blank-provider",
        "blank-model",
        "strict-projection",
        "namespaced-model",
        "gateway-model",
        "caller-schemas",
        "system-in-place",
        "app-note",
    ],
)
def test_crewai_endpoint_uses_normalized_model_with_real_provider_loopback(
    tmp_path, proof_case
):
    output = tmp_path / f"{proof_case}.json"
    completed = subprocess.run(
        [
            sys.executable,
            str(Path(__file__).resolve()),
            "--proof-case", proof_case,
            "--output", str(output),
        ],
        cwd=tmp_path,
        env=isolated_environment(tmp_path),
        text=True,
        capture_output=True,
        timeout=90,
    )
    assert completed.returncode == 0, completed.stdout + completed.stderr
    # No console panel for every Flow and Agent a run starts: the Bot's log is its own again.
    assert "Flow Execution" not in completed.stdout + completed.stderr


def test_crewai_endpoint_forwards_caller_tools_and_accepts_tool_result_continuation(
    tmp_path,
):
    output = tmp_path / "caller-tool.json"
    completed = subprocess.run(
        [
            sys.executable,
            str(Path(__file__).resolve()),
            "--proof-case",
            "caller-tool",
            "--output",
            str(output),
        ],
        cwd=tmp_path,
        env=isolated_environment(tmp_path),
        text=True,
        capture_output=True,
        timeout=90,
    )
    assert completed.returncode == 0, completed.stdout + completed.stderr


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--proof-case",
        choices=[
            "blank-provider",
            "blank-model",
            "strict-projection",
            "caller-tool",
            "caller-schemas",
            "system-in-place",
            "app-note",
            "namespaced-model",
            "gateway-model",
        ],
        required=True,
    )
    parser.add_argument("--output", type=Path, required=True)
    arguments = parser.parse_args()
    run_loopback_proof(arguments.proof_case, arguments.output)

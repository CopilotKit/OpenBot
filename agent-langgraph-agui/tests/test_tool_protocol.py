"""Production AG-UI endpoint -> real model SDK -> controlled HTTP boundary.

No provider credentials, auth stores, Docker or native UI are used. Every model answer comes from
aimock (`model_answers.py`), strict, from the fixtures each test writes for its own steps: a request
no fixture answers is refused, so a run that asks the model something the test did not expect
fails. What the model was sent is aimock's journal of it. OpenBot's own tool callback
(`/api/agent-tools/call`), which is not a model, is a small local server here. These checks are
protocol regressions, not live bot proof.
"""

import asyncio
import json
import sys
import time
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock, Thread
from uuid import uuid4

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from model_answers import answering, any_request, in_turn, reach_pinned_hosts, verbatim
from src import main
from test_provider_boundaries import (
    _install_loopback_socket_guard,
    _write_synthetic_chatgpt_store,
)


def tool(name):
    return {
        "name": name,
        "description": "Public protocol proof",
        "parameters": {
            "type": "object",
            "properties": {"value": {"type": "string"}},
            "required": ["value"],
        },
    }


# The arguments every call in these tests is made with.
ARGUMENTS = {"value": "public marker"}


def call(name, call_id=None, arguments=ARGUMENTS):
    """One call the model makes, as an aimock fixture's `toolCalls` entry."""
    return {"id": call_id or "call-" + name, "name": name, "arguments": json.dumps(arguments)}


def calls_then_answer(names, answer="Done with the tools.", *, called=None):
    """A run asked with `names` as the person's message: the model calls each of `called` (every
    one of `names` by default) at once, and once a result is back it answers in words."""
    message = ",".join(names)
    return [
        {
            "match": {"userMessage": message, "hasToolResult": False},
            "response": {"toolCalls": [call(name) for name in called or names]},
        },
        {
            "match": {"userMessage": message, "hasToolResult": True},
            "response": {"content": answer},
        },
    ]


def refusing(status, body):
    """Every model request refused by the provider with `status` and `body`, exactly as it sends
    them."""
    return [{**fixture, "match": {}} for fixture in verbatim(status, body)]


class Boundary(dict):
    """The run's two outside parties: the model (aimock, once a test `serve`s its fixtures) and
    OpenBot's tool callback (a local server).

    `boundary["model"]`: the body of each request the model was sent, oldest first, from aimock's
    journal. `boundary["callback"]`: each callback OpenBot received, `{"body", "token"}`. A test
    sets `callback_status`, `callback_body` or `callback_authorize` for how OpenBot answers it.
    """

    def __init__(self, monkeypatch, stack):
        super().__init__(callback=[], callback_status=200)
        self._monkeypatch = monkeypatch
        self._stack = stack
        self.provider = None

    def serve(self, fixtures):
        """aimock answering the model's requests with `fixtures`, and the engine pointed at it."""
        self.provider = self._stack.enter_context(answering(fixtures))
        self._monkeypatch.setenv("OPENAI_BASE_URL", self.provider.url + "/v1")
        return self.provider

    def __getitem__(self, key):
        if key == "model":
            return [request["body"] for request in self.provider.requests] if self.provider else []
        return super().__getitem__(key)


@pytest.fixture
def boundary(monkeypatch):
    _install_loopback_socket_guard()
    for name in [
        "CHATGPT_AUTH_FILE",
        "OPENAI_BASE_URL",
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_BASE_URL",
        "GOOGLE_GENERATIVE_AI_API_KEY",
        "GOOGLE_GENERATIVE_AI_BASE_URL",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "OPENBOT_TOOL_URL",
        "AGENT_TOOL_TOKEN",
    ]:
        monkeypatch.delenv(name, raising=False)
    for name, value in {
        "BOT_PROVIDER": "openai",
        "BOT_MODEL": "protocol-proof",
        "OPENAI_API_KEY": "synthetic-model-key",
        "MANAGED_AGENT_TOKEN": "synthetic-server-token",
    }.items():
        monkeypatch.setenv(name, value)

    with ExitStack() as stack:
        captured = Boundary(monkeypatch, stack)

        class Callback(BaseHTTPRequestHandler):
            """OpenBot's `/api/agent-tools/call`: runs a deployment's tool for the Bot."""

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                token = self.headers.get("x-openbot-agent-token")
                captured["callback"].append({"body": body, "token": token})
                status = captured["callback_status"]
                if authorize := captured.get("callback_authorize"):
                    status = authorize(body, token)
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                reply = captured.get(
                    "callback_body", {"text": "deployment result: public marker 43"}
                )
                self.wfile.write(
                    reply if isinstance(reply, bytes) else json.dumps(reply).encode()
                )

            def log_message(self, *_args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Callback)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        monkeypatch.setenv(
            "OPENBOT_TOOL_URL", f"http://127.0.0.1:{server.server_port}/api/agent-tools/call"
        )
        monkeypatch.setenv("AGENT_TOOL_TOKEN", "synthetic-callback-token")
        try:
            yield captured
        finally:
            server.shutdown()
            server.server_close()
            thread.join()


def run_input(
    names,
    *,
    thread=None,
    messages=None,
    deployment=(),
    assertion="synthetic-run-assertion",
):
    return {
        "threadId": thread or str(uuid4()),
        "runId": str(uuid4()),
        "messages": messages
        or [{"id": "user-" + str(uuid4()), "role": "user", "content": ",".join(names)}],
        "tools": [tool(name) for name in names],
        "context": [],
        "state": {},
        "forwardedProps": {
            "openbotDeploymentTools": list(deployment),
            "openbotRun": assertion,
        },
    }


async def run_protocol(body, *, allow_error=False):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=main.app), base_url="http://test"
    ) as client:
        response = await client.post(
            "/", json=body, headers={"x-openbot-agent-token": "synthetic-server-token"}
        )
    assert response.status_code == 200
    events = [
        json.loads(line[6:])
        for line in response.text.splitlines()
        if line.startswith("data: ")
    ]
    if not allow_error:
        assert not [e for e in events if e["type"] == "RUN_ERROR"], events
        assert events[-1]["type"] == "RUN_FINISHED", events
    return events


@pytest.mark.asyncio
@pytest.mark.parametrize("status,expected", [(401, True), (403, True), (400, False)])
async def test_only_provider_auth_status_emits_model_refresh_code(
    boundary, status, expected
):
    boundary.serve(
        refusing(
            status,
            {"error": {"message": "controlled provider refusal", "type": "authentication_error"}},
        )
    )
    events = await run_protocol(run_input([]), allow_error=True)
    errors = [event for event in events if event["type"] == "RUN_ERROR"]
    assert errors
    assert events[-1]["type"] == "RUN_ERROR", "every run ends with a terminal event"
    assert (errors[-1].get("code") == "OPENBOT_MODEL_AUTH_REQUIRED") is expected
    if not expected:
        # Any other refusal ends the run in the provider's own words.
        assert "controlled provider refusal" in errors[-1]["message"]


# OpenAI's answer to a run offered 202 tools, captured from its API on 2026-11-07. Seen on OpenBot
# Desktop as "Error code: 400 - Invalid 'tools': array too long. …" in red under the person's message.
OPENAI_TOO_MANY_TOOLS = (
    400,
    {
        "error": {
            "message": "Invalid 'tools': array too long. Expected an array with maximum length "
            "128, but got an array with length 202 instead.",
            "type": "invalid_request_error",
            "param": "tools",
            "code": "array_above_max_length",
        }
    },
)


@pytest.mark.asyncio
async def test_a_provider_refusal_is_marked_as_one_for_the_server_to_say_in_words(boundary):
    boundary.serve(refusing(*OPENAI_TOO_MANY_TOOLS))
    events = await run_protocol(run_input([]), allow_error=True)
    assert events[-1]["type"] == "RUN_ERROR", "every run ends with a terminal event"
    # The provider's words, which the server keeps for its log and reads to notice a retired model,
    # marked as a refusal so it tells the person in words (the server).
    assert events[-1]["code"] == "OPENBOT_MODEL_REFUSED"
    assert events[-1]["message"] == (
        "Error code: 400 - Invalid 'tools': array too long. Expected an array with maximum "
        "length 128, but got an array with length 202 instead."
    )


# The providers' own billing refusals: xAI's and OpenAI's captured from their APIs on 2026-11-05
# (the xAI team id zeroed), Anthropic's as its API answers it.
XAI_SPENDING_LIMIT = (
    403,
    {
        "code": "permission-denied",
        "error": "Your team 00000000-0000-0000-0000-000000000000 has either used all available "
        "credits or reached its monthly spending limit. To continue making API requests, please "
        "purchase more credits or raise your spending limit.",
    },
)
OPENAI_NO_CREDITS = (
    429,
    {
        "error": {
            "message": "You have no credits remaining. Add credits to continue using the API at "
            "https://platform.openai.com/settings/organization/billing/.",
            "type": "insufficient_quota",
            "param": None,
            "code": "credit_balance_exhausted",
        }
    },
)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "refusal,said",
    [
        (XAI_SPENDING_LIMIT, "has either used all available credits"),
        (OPENAI_NO_CREDITS, "You have no credits remaining"),
    ],
)
async def test_a_provider_out_of_credit_is_told_as_that_never_as_sign_in_again(
    boundary, refusal, said
):
    boundary.serve(refusing(*refusal))
    events = await run_protocol(run_input([]), allow_error=True)
    errors = [event for event in events if event["type"] == "RUN_ERROR"]
    assert events[-1]["type"] == "RUN_ERROR", "every run ends with a terminal event"
    message = errors[-1]["message"]
    assert "Sign in" not in message
    assert errors[-1].get("code") == "OPENBOT_MODEL_BILLING"
    assert "out of credit or has reached its spending limit" in message
    assert said in message


# OpenBot's sign-in proxy answering for Google, as it passes on Google's own refusals: Google's
# words (captured with a free-tier Gemini sign-in on 2026-11-17), and the kind of refusal as `type`.
GEMINI_SIGN_IN_QUOTA = (
    429,
    {
        "error": {
            "message": "You exceeded your current quota, please check your plan and billing "
            "details. For more information on this error, head to: "
            "https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head "
            "to: https://ai.dev/rate-limit. Quota exceeded for metric… Please retry in "
            "9h10m18.213644379s.",
            "type": "rate_limit",
            "code": "RESOURCE_EXHAUSTED",
            "param": None,
        }
    },
)
GEMINI_SIGN_IN_BUSY = (
    503,
    {
        "error": {
            "message": "This model is currently experiencing high demand. Spikes in demand are "
            "usually temporary. Please try again later.",
            "type": "server_error",
            "code": "UNAVAILABLE",
            "param": None,
        }
    },
)
GEMINI_SIGN_IN_RETIRED = (
    404,
    {
        "error": {
            "message": "This model models/gemini-2.5-flash is no longer available to new users. "
            "Please update your code to use models/gemini-3.8-flash for the latest features and "
            "improvements. We recommend you to use the Interactions API "
            "(https://aistudio.google.com/docs/get-started).",
            "type": "model_not_found",
            "code": "NOT_FOUND",
            "param": None,
        }
    },
)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "refusal,category",
    [
        (GEMINI_SIGN_IN_QUOTA, "rate_limit"),
        (GEMINI_SIGN_IN_BUSY, "server_error"),
        (GEMINI_SIGN_IN_RETIRED, "model_not_found"),
    ],
)
async def test_a_sign_in_refusal_keeps_google_words_and_the_kind_it_names(
    boundary, refusal, category
):
    """Found on OpenBot Desktop signed in with Gemini: "ping" got no answer anybody could read.

    The run ends with Google's own words and the kind the sign-in proxy named, as `errorCategory`,
    for the server to say. Google's free-tier quota is a limit that resets, never out of credit,
    however much its words mention billing.
    """
    boundary.serve(refusing(*refusal))
    events = await run_protocol(run_input([]), allow_error=True)
    assert events[-1]["type"] == "RUN_ERROR", "every run ends with a terminal event"
    status, body = refusal
    assert events[-1]["code"] == "OPENBOT_MODEL_REFUSED"
    assert events[-1]["message"] == f"Error code: {status} - {body['error']['message']}"
    assert events[-1]["metadata"] == {"errorCategory": category}


@pytest.mark.asyncio
async def test_a_provider_type_that_is_not_a_category_sends_none(boundary):
    boundary.serve(refusing(*OPENAI_TOO_MANY_TOOLS))
    events = await run_protocol(run_input([]), allow_error=True)
    assert events[-1]["code"] == "OPENBOT_MODEL_REFUSED"
    assert not events[-1].get("metadata")


def closed_port():
    """A loopback port with nothing listening on it."""
    import socket

    # test-server-binding: no server here, a port the test dials expecting a refusal. Held bound
    # instead, macOS can let the request time out rather than refuse it.
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


@pytest.mark.asyncio
async def test_a_model_address_with_nothing_listening_is_told_as_unreachable(
    boundary, monkeypatch
):
    """Seen on OpenBot Desktop: an OpenAI-compatible base URL at host.docker.internal:48123 with
    nothing listening. The harness log said `openai.APIConnectionError` ("All connection attempts
    failed") and the person read only "The Bot stopped before it finished answering. Try again.",
    which says nothing about the model or where to change it."""
    # A model that would answer, at an address the run is not given: nothing reaches it.
    boundary.serve(any_request("never asked"))
    port = closed_port()
    monkeypatch.setenv("OPENAI_BASE_URL", f"http://synthetic-user:synthetic-secret@127.0.0.1:{port}/v1")
    events = await run_protocol(run_input([]), allow_error=True)
    assert events[-1]["type"] == "RUN_ERROR", "every run ends with a terminal event"
    # Coded, so the server says it with the step that fits its edition.
    assert events[-1]["code"] == "OPENBOT_MODEL_UNREACHABLE"
    assert events[-1]["message"] == (
        f"OpenBot couldn't reach the AI model at 127.0.0.1:{port}. "
        "Check that it's running and the address is right."
    )
    # The address is host and port only: never the credentials or the path a URL can carry.
    assert "synthetic-secret" not in json.dumps(events)
    assert not boundary["model"], "nothing answered, so nothing was asked"


@pytest.mark.asyncio
async def test_a_model_host_that_does_not_exist_is_told_the_same_way(boundary, monkeypatch):
    # `.invalid` never resolves (RFC 2606), so this is a DNS failure and never leaves the machine.
    monkeypatch.setenv("OPENAI_BASE_URL", "http://openbot-model.invalid:48123/v1")
    events = await run_protocol(run_input([]), allow_error=True)
    assert events[-1]["type"] == "RUN_ERROR"
    assert events[-1]["code"] == "OPENBOT_MODEL_UNREACHABLE"
    assert events[-1]["message"] == (
        "OpenBot couldn't reach the AI model at openbot-model.invalid:48123. "
        "Check that it's running and the address is right."
    )


@pytest.mark.asyncio
async def test_a_stream_that_breaks_part_way_through_a_call_says_the_connection_dropped(boundary):
    """Found on OpenBot Cloud, 2026-12-03: a Bot said a line and was writing a Google Slides deck
    into a call's arguments when the provider's stream broke. The person read "The Bot stopped
    before it finished answering. Try again." with no way on. The connection dropped, and the run
    says so in the words the server tells as one, with Carry on (provider-refusal.ts)."""
    name = "GOOGLESLIDES_CREATE_SLIDES_MARKDOWN"
    boundary.serve(
        in_turn(
            {
                # The line, then the call, broken by a TCP reset after the first piece of its
                # arguments (as OpenBot Cloud's engine read one, `ECONNRESET`): the role chunk,
                # three of words, the call's name, one of arguments. No finish, no [DONE].
                "response": {"content": "Using the computer.", "toolCalls": [call(name)]},
                "chunkSize": 8,
                "truncateAfterChunks": 6,
                "interruptWith": "reset",
            },
            {"response": {"content": "Carried on."}},
        )
    )
    events = await run_protocol(run_input([name]), allow_error=True)
    types = [event["type"] for event in events]
    # What the person saw before it broke stays: the line and the call it was making.
    assert "TEXT_MESSAGE_CONTENT" in types and "TOOL_CALL_START" in types, types
    assert types.count("RUN_ERROR") == 1 and types[-1] == "RUN_ERROR", events[-1]
    assert events[-1]["code"] == "OPENBOT_MODEL_REFUSED"
    assert events[-1]["metadata"] == {"errorCategory": "unknown"}
    # An OpenAI-compatible base URL that is not OpenAI's names nobody.
    assert events[-1]["message"] == (
        "Connection dropped (ECONNRESET) before your model provider finished answering."
    )
    # Nothing ran: the call never finished, so it never reached OpenBot.
    assert not boundary["callback"]
    # Not asked again here: the server carries the run on.
    assert len(boundary["model"]) == 1

    # Carry on: the next run answers.
    events = await run_protocol(run_input([]))
    assert events[-1]["type"] == "RUN_FINISHED"
    assert len(boundary["model"]) == 2


def test_a_model_that_never_answers_in_time_is_unreachable_too():
    """A timeout is the third way an address can't be reached, and is told the same way."""
    import openai

    from src.tool_runtime import model_address, model_unreachable

    request = httpx.Request("POST", "http://10.0.0.7:8080/v1/chat/completions")
    timeout = openai.APITimeoutError(request=request)
    assert model_unreachable(timeout)
    assert model_address(timeout) == "10.0.0.7:8080"
    # A provider that answered, with whatever status, is not unreachable: it said something.
    refusal = openai.APIStatusError(
        "Error code: 503", response=httpx.Response(503, request=request), body=None
    )
    assert not model_unreachable(refusal)


def test_the_provider_is_named_by_who_serves_the_model(monkeypatch):
    from src.tool_runtime import provider_name

    for base, model, name in [
        ("https://api.x.ai/v1", "grok-4.7", "xAI"),
        ("https://generativelanguage.googleapis.com/v1beta/openai/", "gemini-3.8-flash", "Google"),
        ("http://host.docker.internal:3001/api/model-provider/v1", "grok-4.7", "xAI"),
        ("", "gpt-6.1-terra", "OpenAI"),
    ]:
        monkeypatch.delenv("CHATGPT_AUTH_FILE", raising=False)
        monkeypatch.setenv("BOT_PROVIDER", "openai")
        monkeypatch.setenv("BOT_MODEL", model)
        if base:
            monkeypatch.setenv("OPENAI_BASE_URL", base)
        else:
            monkeypatch.delenv("OPENAI_BASE_URL", raising=False)
        assert provider_name() == name
    monkeypatch.setenv("BOT_PROVIDER", "anthropic")
    assert provider_name() == "Anthropic"


def test_anthropic_credit_balance_refusal_is_billing():
    import anthropic

    from src.tool_runtime import billing_refusal

    request = httpx.Request("POST", "https://api.anthropic.com/v1/messages")
    body = {
        "type": "error",
        "error": {
            "type": "invalid_request_error",
            "message": "Your credit balance is too low to access the Anthropic API. Please go "
            "to Plans & Billing to upgrade or purchase credits.",
        },
    }
    error = anthropic.BadRequestError(
        "Error code: 400", response=httpx.Response(400, request=request, json=body), body=body
    )
    message = billing_refusal(error)
    assert message and "Your credit balance is too low" in message
    # A refusal for anything else keeps its own handling.
    other = {"type": "error", "error": {"type": "invalid_request_error", "message": "bad tool"}}
    assert (
        billing_refusal(
            anthropic.BadRequestError(
                "Error code: 400",
                response=httpx.Response(400, request=request, json=other),
                body=other,
            )
        )
        is None
    )


def snapshot(events):
    return next(
        e["messages"] for e in reversed(events) if e["type"] == "MESSAGES_SNAPSHOT"
    )


def tool_results(request):
    """The tool results a model request carried, in order: `(tool_call_id, content)`."""
    return [
        (message["tool_call_id"], message["content"])
        for message in request["messages"]
        if message["role"] == "tool"
    ]


@pytest.mark.asyncio
async def test_a2ui_catalog_context_reaches_model_without_entering_history(boundary):
    boundary.serve(
        [
            {"match": {"userMessage": "Draw a trip card"}, "response": {"content": "A card."}},
            {"match": {"userMessage": "Continue"}, "response": {"content": "Carried on."}},
        ]
    )
    body = run_input(
        [],
        messages=[
            {"id": "context-request", "role": "user", "content": "Draw a trip card"}
        ],
    )
    catalog = json.dumps(
        {
            "catalogId": "https://a2ui.org/specification/v0_9/basic_catalog.json",
            "components": {"Card": {"properties": {"component": {"const": "Card"}}}},
        }
    )
    body["context"] = [
        {
            "description": (
                "A2UI Component Schema — available components for generating UI surfaces. "
                "Use these component names and properties when creating A2UI operations."
            ),
            "value": catalog,
        },
        {
            "description": "A2UI render tool usage guide",
            "value": "Use component: Card, not type: card. Actions use event.name.",
        },
    ]

    events = await run_protocol(body)
    model_messages = boundary["model"][0]["messages"]
    system = [
        message["content"] for message in model_messages if message["role"] == "system"
    ]
    assert any(catalog in content for content in system)
    assert any("Actions use event.name." in content for content in system)
    # Context, never a turn of the conversation.
    assert not any(
        catalog in json.dumps(message["content"])
        for message in model_messages
        if message["role"] != "system"
    )
    assert catalog not in json.dumps(snapshot(events))
    assert "synthetic-run-assertion" not in json.dumps(model_messages)

    # A later request on the same graph thread uses its current context, not a checkpointed catalog.
    body["runId"] = str(uuid4())
    body["messages"] = [{"id": "context-next", "role": "user", "content": "Continue"}]
    body["context"] = []
    await run_protocol(body)
    assert len(boundary["model"]) == 2
    assert catalog not in json.dumps(boundary["model"][-1]["messages"])


@pytest.mark.asyncio
@pytest.mark.parametrize("name", ["computer_navigate", "computer_run_command", "copilotkit_load_skill", "copilotkit_read_skill_file"])
async def test_surface_tool_calls_end_then_consume_actual_client_result(boundary, name):
    result = "actual client result: public marker 43"
    boundary.serve(
        [
            {
                "match": {"userMessage": name, "toolName": name, "hasToolResult": False},
                "response": {"toolCalls": [call(name)]},
            },
            # Answered only when the last message is the result of the call the model made.
            {
                "match": {"toolCallId": "call-" + name, "toolResultContains": result},
                "response": {"content": "Read the result."},
            },
        ]
    )
    body = run_input([name])
    body["context"] = [{"description": "OpenBot learned skills", "value": "LEARNED_CATALOG_MARKER"}]
    first = await run_protocol(body)
    assert "LEARNED_CATALOG_MARKER" in json.dumps(boundary["model"][0]["messages"])
    assert [t["function"]["name"] for t in boundary["model"][0].get("tools", [])] == [
        name
    ]
    assert any(
        e["type"] == "TOOL_CALL_START" and e["toolCallName"] == name for e in first
    )
    assert boundary["callback"] == []
    assert len(boundary["model"]) == 1
    history = snapshot(first)
    history.append(
        {
            "id": "result-public",
            "role": "tool",
            "toolCallId": "call-" + name,
            "content": result,
        }
    )
    second = await run_protocol(
        run_input([name], thread=body["threadId"], messages=history)
    )
    assert len(boundary["model"]) == 2
    assert tool_results(boundary["model"][-1]) == [("call-" + name, result)]
    assert snapshot(second)[-1] == {
        "id": snapshot(second)[-1]["id"],
        "role": "assistant",
        "content": "Read the result.",
    }
    assert boundary["callback"] == []


@pytest.mark.asyncio
async def test_deployment_tool_executes_only_via_signed_callback_and_continues(
    boundary,
):
    boundary.serve(calls_then_answer(["granted_lookup"]))
    events = await run_protocol(
        run_input(["granted_lookup"], deployment=["granted_lookup"])
    )
    assert boundary["callback"] == [
        {
            "body": {
                "name": "granted_lookup",
                "args": ARGUMENTS,
                "run": "synthetic-run-assertion",
            },
            "token": "synthetic-callback-token",
        }
    ]
    assert len(boundary["model"]) == 2
    # What OpenBot answered is what the model is given, against the call it made.
    assert tool_results(boundary["model"][-1]) == [
        ("call-granted_lookup", "deployment result: public marker 43")
    ]
    assert any(
        m.get("role") == "tool" and m.get("content") == "deployment result: public marker 43"
        for m in snapshot(events)
    )
    assert "synthetic-run-assertion" not in json.dumps(events)
    assert "synthetic-callback-token" not in json.dumps(events)
    assert "synthetic-callback-token" not in json.dumps(boundary["model"])


@pytest.mark.asyncio
async def test_a_turn_of_many_deployment_tool_steps_runs_to_its_answer(boundary):
    """No count ends a turn. The deployment's tools are answered here, so a long task is many steps
    in one run, and LangGraph's 25 graph steps ended it at its twelfth call with an error."""
    steps = 30
    boundary.serve(
        in_turn(
            *(
                {
                    "response": {
                        "toolCalls": [
                            call("granted_lookup", f"call-step-{step}", {"value": f"step {step}"})
                        ]
                    }
                }
                for step in range(steps)
            ),
            {"response": {"content": "Every step is done."}},
        )
    )
    events = await run_protocol(
        run_input(["granted_lookup"], deployment=["granted_lookup"])
    )
    assert [each["body"]["args"] for each in boundary["callback"]] == [
        {"value": f"step {step}"} for step in range(steps)
    ]
    assert len(boundary["model"]) == steps + 1
    # Each step's model request carries every result so far, each against its own call.
    assert [len(tool_results(request)) for request in boundary["model"]] == list(range(steps + 1))
    final = snapshot(events)[-1]
    assert (final["role"], final["content"]) == ("assistant", "Every step is done."), (
        "the turn ends in the model's answer"
    )


@pytest.mark.asyncio
async def test_mixed_surface_and_deployment_turn_yields_without_executing_either(
    boundary,
):
    names = ["computer_navigate", "granted_lookup"]
    boundary.serve(calls_then_answer(names))
    events = await run_protocol(run_input(names, deployment=["granted_lookup"]))
    assert [e["toolCallName"] for e in events if e["type"] == "TOOL_CALL_START"] == names
    assert boundary["callback"] == []
    assert len(boundary["model"]) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("missing", ["assertion", "token"])
async def test_callback_refuses_missing_signed_scope_without_network(
    boundary, monkeypatch, missing
):
    boundary.serve(calls_then_answer(["granted_lookup"]))
    if missing == "token":
        monkeypatch.delenv("AGENT_TOOL_TOKEN")
    body = run_input(
        ["granted_lookup"],
        deployment=["granted_lookup"],
        assertion="" if missing == "assertion" else "synthetic-run-assertion",
    )
    events = await run_protocol(body)
    assert boundary["callback"] == []
    [(call_id, content)] = tool_results(boundary["model"][-1])
    assert call_id == "call-granted_lookup"
    assert content.startswith("Refused.")
    assert any(
        m.get("role") == "tool" and m.get("content", "").startswith("Refused.")
        for m in snapshot(events)
    )


@pytest.mark.asyncio
async def test_http_refusal_is_not_reported_as_tool_success(boundary):
    boundary.serve(calls_then_answer(["granted_lookup"]))
    boundary["callback_status"] = 403
    await run_protocol(run_input(["granted_lookup"], deployment=["granted_lookup"]))
    assert len(boundary["callback"]) == 1
    [(_, content)] = tool_results(boundary["model"][-1])
    assert "403" in content
    assert "deployment result" not in content


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "reply", "expected"),
    [
        (
            403,
            {"error": "That token is not for this Bot."},
            "Refused. Tool callback returned HTTP 403. That token is not for this Bot.",
        ),
        (
            400,
            {"error": "  Tool args must be a JSON object.  "},
            "Refused. Tool callback returned HTTP 400. Tool args must be a JSON object.",
        ),
        (401, {"error": "   "}, "Refused. Tool callback returned HTTP 401."),
        (502, b"<html>Bad Gateway</html>", "Refused. Tool callback returned HTTP 502."),
    ],
)
async def test_http_refusal_tells_the_model_the_deployments_reason(
    boundary, status, reply, expected
):
    # `/api/agent-tools/call` answers a callback it will not run with the reason under `error`, and
    # the harness passes that reason on: without it the model knows only a status code, and cannot
    # tell the person why or repair its call.
    boundary.serve(calls_then_answer(["granted_lookup"]))
    boundary["callback_status"] = status
    boundary["callback_body"] = reply
    await run_protocol(run_input(["granted_lookup"], deployment=["granted_lookup"]))
    assert tool_results(boundary["model"][-1]) == [("call-granted_lookup", expected)]


@pytest.mark.asyncio
async def test_computer_calls_made_together_run_one_at_a_time_in_order(boundary):
    # A model that calls tools in parallel sends a form's fields in one step. A Bot has one browser,
    # and side by side the fields took the focus from each other; a click could overtake the typing.
    names = ["computer_type", "computer_click", "computer_key", "granted_lookup"]
    computer = names[:3]
    running = {"now": 0, "most": 0}
    spans = {}
    lock = Lock()

    def authorize(body, _token):
        started = time.monotonic()
        with lock:
            if body["name"] in computer:
                running["now"] += 1
                running["most"] = max(running["most"], running["now"])
        # Long enough that calls sent together would overlap.
        time.sleep(0.15)
        with lock:
            if body["name"] in computer:
                running["now"] -= 1
            spans[body["name"]] = (started, time.monotonic())
        return 200

    boundary.serve(calls_then_answer(names))
    boundary["callback_authorize"] = authorize
    events = await run_protocol(run_input(names, deployment=names))
    called = [each["body"]["name"] for each in boundary["callback"]]
    assert [name for name in called if name in computer] == computer
    assert running["most"] == 1
    # Everything else still runs beside them: the lookup overlaps the computer's calls rather than waiting for them.
    lookup_start, lookup_end = spans["granted_lookup"]
    assert any(
        start < lookup_end and lookup_start < end
        for name, (start, end) in spans.items()
        if name in computer
    )
    # The model reads each answer against the call it made, in the order it made them.
    expected = ["call-" + name for name in names]
    assert [m["toolCallId"] for m in snapshot(events) if m.get("role") == "tool"] == expected
    assert [call_id for call_id, _ in tool_results(boundary["model"][-1])] == expected


@pytest.mark.asyncio
async def test_next_request_does_not_inherit_old_tool_offer(boundary):
    boundary.serve(
        in_turn(
            {"response": {"toolCalls": [call("computer_navigate")]}},
            {"response": {"content": "No tool was offered."}},
        )
    )
    body = run_input(["computer_navigate"])
    first = await run_protocol(body)
    assert [t["function"]["name"] for t in boundary["model"][0]["tools"]] == ["computer_navigate"]
    history = snapshot(first)
    history.append({"id": "new-user", "role": "user", "content": "computer_navigate"})
    next_body = run_input([], thread=body["threadId"], messages=history)
    next_body["state"] = {"tools": [tool("computer_navigate")]}
    await run_protocol(next_body)
    assert len(boundary["model"]) == 2
    assert not boundary["model"][-1].get("tools")
    assert boundary["callback"] == []


@pytest.mark.asyncio
async def test_concurrent_requests_keep_tool_ownership_and_assertions_separate(
    boundary,
):
    # Each run's model answers it alone, told apart by the person's message.
    boundary.serve(
        calls_then_answer(["computer_navigate"]) + calls_then_answer(["granted_lookup"])
    )
    await asyncio.gather(
        run_protocol(run_input(["computer_navigate"])),
        run_protocol(
            run_input(
                ["granted_lookup"],
                deployment=["granted_lookup"],
                assertion="other-synthetic-run",
            )
        ),
    )
    assert len(boundary["callback"]) == 1
    assert boundary["callback"][0]["body"]["run"] == "other-synthetic-run"
    assert boundary["callback"][0]["body"]["name"] == "granted_lookup"
    # The surface's call yielded at once; the deployment's ran and was answered.
    assert len(boundary["model"]) == 3


@pytest.mark.asyncio
async def test_undeclared_model_tool_is_handed_back_without_callback(boundary):
    """A call to a tool this run was not offered is never run here, and never ends the run in an
    error: it is handed back for the caller to answer, as a call the surface owns is."""
    boundary.serve(calls_then_answer(["granted_lookup"], called=["undeclared_tool"]))
    events = await run_protocol(
        run_input(["granted_lookup"], deployment=["granted_lookup", "undeclared_tool"]),
        allow_error=True,
    )
    # The model was offered only what the run declared.
    assert [t["function"]["name"] for t in boundary["model"][0]["tools"]] == ["granted_lookup"]
    assert not any(e["type"] == "RUN_ERROR" for e in events)
    assert events[-1]["type"] == "RUN_FINISHED"
    assert [
        e["toolCallName"] for e in events if e["type"] == "TOOL_CALL_START"
    ] == ["undeclared_tool"]
    assert boundary["callback"] == []
    assert len(boundary["model"]) == 1


@pytest.mark.asyncio
async def test_same_thread_does_not_reuse_prior_deployment_ownership(boundary):
    boundary.serve(
        in_turn(
            {"response": {"toolCalls": [call("granted_lookup")]}},
            {"response": {"content": "Looked it up."}},
            {"response": {"toolCalls": [call("granted_lookup", "call-granted_lookup-again")]}},
        )
    )
    first_body = run_input(["granted_lookup"], deployment=["granted_lookup"])
    first = await run_protocol(first_body)
    history = snapshot(first)
    history.append({"id": "second-user", "role": "user", "content": "granted_lookup"})
    second = run_input(
        ["granted_lookup"], thread=first_body["threadId"], messages=history
    )
    second["forwardedProps"] = {}
    events = await run_protocol(second)
    assert len(boundary["callback"]) == 1
    assert len(boundary["model"]) == 3
    # The second run's call is handed back, not run under the first run's grant.
    assert [e["toolCallId"] for e in events if e["type"] == "TOOL_CALL_START"] == [
        "call-granted_lookup-again"
    ]


CODEX_RESPONSES = "https://chatgpt.com/backend-api/codex/responses"


@pytest.mark.asyncio
async def test_chatgpt_plan_sdk_emits_both_surface_calls_and_consumes_results(
    boundary, monkeypatch, tmp_path
):
    auth_file = tmp_path / "synthetic-chatgpt-auth.json"
    _write_synthetic_chatgpt_store(auth_file)
    monkeypatch.setenv("CHATGPT_AUTH_FILE", str(auth_file))
    monkeypatch.setenv("BOT_MODEL", "gpt-5.5")
    names = ["computer_navigate", "computer_run_command"]
    # The plan's Codex backend, answered by aimock: the client addresses chatgpt.com, and the
    # request reaches aimock with its path. The base URL the boundary sets is the same aimock, so a
    # request that went there instead would show on its own path.
    backend = boundary.serve(
        in_turn(
            {"response": {"toolCalls": [call(name) for name in names]}},
            {"response": {"content": "Both client results: public marker 43"}},
        )
    )
    reach_pinned_hosts(monkeypatch, backend)

    body = run_input(names)
    first = await run_protocol(body)
    captured = boundary["model"]
    assert [t["name"] for t in captured[0]["tools"]] == names
    assert [e["toolCallName"] for e in first if e["type"] == "TOOL_CALL_START"] == names
    assert boundary["callback"] == []
    history = snapshot(first)
    history.extend(
        {
            "id": "result-" + name,
            "role": "tool",
            "toolCallId": "call-" + name,
            "content": "client " + name + " result: public marker 43",
        }
        for name in names
    )
    second = await run_protocol(
        run_input(names, thread=body["threadId"], messages=history)
    )
    assert backend.targeted == [CODEX_RESPONSES] * 2
    assert [request["path"] for request in backend.requests] == [
        "/backend-api/codex/responses"
    ] * 2, "never the base URL's Chat Completions"
    captured = boundary["model"]
    results = [
        part
        for part in captured[1]["input"]
        if part.get("type") == "function_call_output"
    ]
    assert {part["call_id"]: part["output"] for part in results} == {
        "call-" + name: "client " + name + " result: public marker 43" for name in names
    }
    final = snapshot(second)[-1]
    assert (final["role"], final["content"]) == (
        "assistant",
        "Both client results: public marker 43",
    )
    assert "synthetic-access" not in json.dumps(first + second)
    # Streamed owners and final history must describe the same messages. A
    # Responses API metadata-only chunk has the provider ID before text/tools.
    for events in (first, second):
        final_ids = {message["id"] for message in snapshot(events)}
        for event in events:
            if event["type"] == "TEXT_MESSAGE_START":
                assert event["messageId"] in final_ids
            elif event["type"] == "TOOL_CALL_START":
                assert event["parentMessageId"] in final_ids

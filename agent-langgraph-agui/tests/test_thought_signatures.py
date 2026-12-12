"""Gemini's thought signature on a tool call survives every way a turn goes on.

Gemini 3 gives the first function call of each step a thought signature, and refuses the next
request when the first call of any step in the current turn (everything after the latest user
message that has words, not a function response) comes back without the signature it issued:
400, "Function call is missing a thought_signature in functionCall parts". Earlier turns are not
checked. Natively the signature is the part's `thoughtSignature`; on Google's OpenAI-compatible
endpoint it is `tool_calls[i].extra_content.google.thought_signature`
(https://ai.google.dev/gemini-api/docs/thought-signatures).

A turn goes on two ways here:
- A call the caller owns (a computer or UI tool) ends the run. The next run rebuilds the turn from
  the thread the server sends, so the signature has to leave on the call, as AG-UI carries a
  provider's opaque artefact (REASONING_ENCRYPTED_VALUE with subtype "tool-call", and
  `encryptedValue` on the call in the snapshot), and come back from the thread onto the call.
- A deployment tool is answered inside the run, and the next step is sent the call as the model
  client kept it.

Gemini is aimock (`model_answers.py`), strict, on both wires: it serves the signature on a Gemini 3
model's first call and refuses a request whose current turn sends a step's first call back without
the signature it served, with Google's own error, as Gemini does. Every check goes through the
production AG-UI endpoint.
"""

import json
import sys
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from model_answers import answering, at_base_url
from test_model_choice import environment, finished, run, run_body  # noqa: F401

MODEL = "gemini-3.6-flash"
TOOL = "show_card"
# The signature Gemini gave the call, as a recording of a real answer carries it (base64).
SIGNATURE = "Z2VtaW5pLXNpZ25hdHVyZS0x"

# Gemini calls `show_card` on a step with no function response pending, with the signature above,
# and answers in words once the call's result is back.
GEMINI = [
    {
        "match": {"model": MODEL, "hasToolResult": False},
        "response": {
            "toolCalls": [
                {
                    "name": TOOL,
                    "arguments": json.dumps({"title": "card 1"}),
                    "thoughtSignature": SIGNATURE,
                }
            ]
        },
    },
    {"match": {"model": MODEL, "hasToolResult": True}, "response": {"content": "Done."}},
]


@contextmanager
def gemini(monkeypatch, wire):
    """Gemini, served by aimock, and the engine pointed at it on `wire`."""
    with answering(GEMINI) as served:
        if wire == "native":
            monkeypatch.setenv("BOT_PROVIDER", "google")
            monkeypatch.setenv("GOOGLE_API_KEY", "synthetic-google")
            monkeypatch.setenv("GOOGLE_GENERATIVE_AI_BASE_URL", served.url)
        else:
            # How OpenBot Desktop reaches Gemini: an OpenAI-compatible endpoint, BOT_PROVIDER unset.
            monkeypatch.setenv("OPENAI_API_KEY", "synthetic-google")
            monkeypatch.setenv("OPENAI_BASE_URL", f"{served.url}/v1beta/openai")
        yield served


@contextmanager
def deployment_tools():
    """OpenBot's own tool endpoint (`/api/agent-tools/call`), which answers a deployment tool's call
    inside the run. Not a model: the model's answers come from aimock."""

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            self.rfile.read(int(self.headers["Content-Length"]))
            data = json.dumps({"text": "Card shown."}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *_args):
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}/api/agent-tools/call"
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def signatures_sent(request):
    """The signature on the first call of each model step the request sent, in order (None for a
    step whose first call carried none), on either wire."""
    body = request["body"]
    if "contents" in body:
        steps = [
            [part for part in content.get("parts") or [] if "functionCall" in part]
            for content in body["contents"]
            if content.get("role") == "model"
        ]
        return [calls[0].get("thoughtSignature") for calls in steps if calls]
    steps = [
        message["tool_calls"]
        for message in body["messages"]
        if message.get("role") == "assistant" and message.get("tool_calls")
    ]
    return [
        ((calls[0].get("extra_content") or {}).get("google") or {}).get("thought_signature")
        for calls in steps
    ]


def body_for(thread, *, deployment=False):
    body = run_body(model={"model": MODEL}, tools=(TOOL,))
    body["messages"] = thread
    if deployment:
        body["forwardedProps"]["openbotDeploymentTools"] = [TOOL]
    return body


def snapshot(events):
    [*_, last] = [event for event in events if event["type"] == "MESSAGES_SNAPSHOT"]
    return last["messages"]


WIRES = [pytest.param("native", id="gemini-api"), pytest.param("compatible", id="openai-compatible")]
ASKED = [{"id": "user-1", "role": "user", "content": "Show me a card."}]


@pytest.mark.asyncio
@pytest.mark.parametrize("wire", WIRES)
async def test_a_handed_back_call_keeps_its_signature_into_the_next_run(monkeypatch, wire):
    """The live failure's shape: a UI tool ends the run, and its result comes back in the next."""
    with gemini(monkeypatch, wire) as served:
        first = finished(await run(body_for(ASKED)))

        # The signature leaves on the call, the AG-UI way.
        [call] = [event for event in first if event["type"] == "TOOL_CALL_START"]
        assert call["toolCallName"] == TOOL
        sealed = [event for event in first if event["type"] == "REASONING_ENCRYPTED_VALUE"]
        assert sealed == [
            {
                "type": "REASONING_ENCRYPTED_VALUE",
                "subtype": "tool-call",
                "entityId": call["toolCallId"],
                "encryptedValue": SIGNATURE,
            }
        ]
        thread = snapshot(first)
        [assistant] = [message for message in thread if message.get("toolCalls")]
        assert [tool_call.get("encryptedValue") for tool_call in assistant["toolCalls"]] == [SIGNATURE]

        # The server sends the thread back with the caller's result, and the turn goes on.
        thread.append(
            {"id": "tool-1", "role": "tool", "toolCallId": call["toolCallId"], "content": "Card shown."}
        )
        second = finished(await run(body_for(thread)))

    first_ask, then = served.requests
    assert signatures_sent(first_ask) == []
    # The signature Gemini gave, back on the call, not a placeholder that only gets past the check.
    assert signatures_sent(then) == [SIGNATURE]
    assert [request["status"] for request in served.requests] == [200, 200]
    assert snapshot(second)[-1]["content"] == "Done."


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("wire", "sent", "statuses", "ended"),
    [
        # Google's own SDK puts Google's placeholder on a call that has no signature: Gemini takes
        # it, so only the test above, which asks for Gemini's own signature, sees the loss.
        pytest.param("native", "skip_thought_signature_validator", [200, 200], "RUN_FINISHED", id="gemini-api"),
        # An OpenAI client sends the call unsigned, and Gemini refuses it.
        pytest.param("compatible", None, [200, 400], "RUN_ERROR", id="openai-compatible"),
    ],
)
async def test_a_call_handed_back_without_its_signature_is_not_sent_gemini_s(
    monkeypatch, wire, sent, statuses, ended
):
    """What holds the test above: a thread that lost the signature does not carry Gemini's back,
    and on the OpenAI-compatible wire Gemini, as aimock serves it, refuses the next run."""
    with gemini(monkeypatch, wire) as served:
        first = finished(await run(body_for(ASKED)))
        [call] = [event for event in first if event["type"] == "TOOL_CALL_START"]
        thread = snapshot(first)
        for message in thread:
            for tool_call in message.get("toolCalls") or []:
                tool_call.pop("encryptedValue", None)
        thread.append(
            {"id": "tool-1", "role": "tool", "toolCallId": call["toolCallId"], "content": "Card shown."}
        )
        second = await run(body_for(thread))

    assert [event["type"] for event in second][-1] == ended
    assert [request["status"] for request in served.requests] == statuses
    assert signatures_sent(served.requests[1]) == [sent]


@pytest.mark.asyncio
@pytest.mark.parametrize("wire", WIRES)
async def test_a_call_answered_in_the_run_keeps_its_signature_for_the_next_step(monkeypatch, wire):
    with gemini(monkeypatch, wire) as served, deployment_tools() as tool_url:
        monkeypatch.setenv("AGENT_TOOL_TOKEN", "synthetic-tool-token")
        monkeypatch.setenv("OPENBOT_TOOL_URL", tool_url)
        events = finished(await run(body_for(ASKED, deployment=True)))

    first_step, next_step = served.requests
    assert signatures_sent(first_step) == []
    assert signatures_sent(next_step) == [SIGNATURE]
    assert snapshot(events)[-1]["content"] == "Done."


@pytest.mark.asyncio
async def test_a_signature_reaches_only_gemini(monkeypatch):
    """A thread made on Gemini, now answered by OpenAI: the call goes in OpenAI's shape, unsigned."""
    thread = [
        {"id": "user-1", "role": "user", "content": "Show me a card."},
        {
            "id": "assistant-1",
            "role": "assistant",
            "content": "",
            "toolCalls": [
                {
                    "id": "call-1",
                    "type": "function",
                    "function": {"name": TOOL, "arguments": json.dumps({"title": "card 1"})},
                    "encryptedValue": SIGNATURE,
                }
            ],
        },
        {"id": "tool-1", "role": "tool", "toolCallId": "call-1", "content": "Card shown."},
    ]
    with at_base_url() as (base, bodies):
        monkeypatch.setenv("OPENAI_API_KEY", "sk-synthetic")
        monkeypatch.setenv("OPENAI_BASE_URL", f"{base}/v1")
        monkeypatch.setenv("COPILOTKIT_OPENAI_API", "chat")
        body = run_body(model={"model": "gpt-4o-mini"}, tools=(TOOL,))
        body["messages"] = thread
        finished(await run(body))

    [sent] = bodies
    # The thread's own signature is nowhere in what OpenAI was sent.
    assert SIGNATURE not in json.dumps(sent)
    [assistant] = [message for message in sent["messages"] if message.get("tool_calls")]
    assert [call["id"] for call in assistant["tool_calls"]] == ["call-1"]
    assert "extra_content" not in assistant["tool_calls"][0]

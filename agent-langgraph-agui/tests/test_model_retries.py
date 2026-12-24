"""A model call that fails for a passing reason is asked again, and the turn carries on.

Every check goes through the production AG-UI endpoint, with the engine's real model client
pointed at a provider on localhost that answers as the real one does: its status, its JSON error
body, its headers (`retry-after-ms`, `retry-after`, `x-should-retry`), its streamed answer, and a
TCP reset part way through one. The ChatGPT plan's backend, whose address the client pins, is
answered at the HTTP client's send instead, as in test_model_choice.py.

The policy is the one every engine reads (shared/model-retry.json, through shared/model_retry.py);
test_shared_retry_policy.py holds its reading to real provider answers. These hold this engine to it
end to end.
"""

import json
import socket
import struct
import sys
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from types import SimpleNamespace

import httpx2
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from test_model_choice import TOKEN, responses_events, run, run_body
from test_provider_boundaries import (
    _install_loopback_socket_guard,
    _write_synthetic_chatgpt_store,
)

from src import model_retries

# shared/, on the path `model_retries` puts it on.
from app_note import is_app_note  # noqa: E402

# Real answers providers gave OpenBot, kept once for every engine's tests.
PROVIDER_ANSWERS = {
    answer["name"]: answer
    for answer in json.loads(
        (
            Path(__file__).resolve().parents[2] / "shared" / "fixtures" / "provider-answers.json"
        ).read_text()
    )["answers"]
}


def provider_answer(name):
    """A fixture answer as this file's provider sends it: its status and its JSON body."""
    answer = PROVIDER_ANSWERS[name]
    return (answer["status"], json.loads(answer["body"]))

CONTINUE = (
    "Your previous response was interrupted by a dropped connection right after the words above. "
    "Continue from exactly where it left off. Do not repeat anything you already said."
)


@pytest.fixture(autouse=True)
def environment(monkeypatch):
    for name in [
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_BASE_URL",
        "BOT_MODEL",
        "BOT_PROVIDER",
        "CHATGPT_AUTH_FILE",
        "COPILOTKIT_OPENAI_API",
        "GOOGLE_API_KEY",
        "GOOGLE_GENERATIVE_AI_BASE_URL",
        "OPENAI_API_BASE",
        "OPENAI_API_KEY",
        "OPENAI_BASE_URL",
        "ALL_PROXY",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "all_proxy",
        "http_proxy",
        "https_proxy",
    ]:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    # No pooled async client to clear: since langchain-openai 1.8.2 every model builds its own.
    yield


# What each provider says, verbatim in shape: status, body and headers.
OPENAI_RATE_LIMIT = (
    429,
    {
        "error": {
            "message": "Rate limit reached for gpt-5.2 in organization org-synthetic on requests "
            "per min (RPM): Limit 500, Used 500, Requested 1. Please try again in 250ms.",
            "type": "requests",
            "param": None,
            "code": "rate_limit_exceeded",
        }
    },
)
OPENAI_NO_QUOTA = (
    429,
    {
        "error": {
            "message": "You exceeded your current quota, please check your plan and billing "
            "details. For more information on this error, read the docs: "
            "https://platform.openai.com/docs/guides/error-codes/api-errors.",
            "type": "insufficient_quota",
            "param": None,
            "code": "insufficient_quota",
        }
    },
)
OPENAI_UNAVAILABLE = (
    503,
    {"error": {"message": "The server is overloaded or not ready yet.", "type": "server_error", "param": None, "code": None}},
)
OPENAI_SERVER_ERROR = (
    500,
    {"error": {"message": "The server had an error while processing your request. Sorry about that!", "type": "server_error", "param": None, "code": None}},
)
OPENAI_BAD_KEY = (
    401,
    {
        "error": {
            "message": "Incorrect API key provided: sk-synth*****. You can find your API key at "
            "https://platform.openai.com/account/api-keys.",
            "type": "invalid_request_error",
            "param": None,
            "code": "invalid_api_key",
        }
    },
)
ANTHROPIC_OVERLOADED = (
    529,
    {"type": "error", "error": {"type": "overloaded_error", "message": "Overloaded"}},
)
ANTHROPIC_NO_CREDIT = (
    400,
    {
        "type": "error",
        "error": {
            "type": "invalid_request_error",
            "message": "Your credit balance is too low to access the Anthropic API. Please go to "
            "Plans & Billing to upgrade or purchase credits.",
        },
    },
)
GEMINI_UNAVAILABLE = (
    503,
    {
        "error": {
            "code": 503,
            "message": "The model is overloaded. Please try again later.",
            "status": "UNAVAILABLE",
        }
    },
)


def refuse(refusal, **headers):
    status, body = refusal
    return ("refuse", status, body, headers)


def answer(text):
    return ("answer", text)


def broken(text=""):
    """A stream that resets part way, after `text`: no finish, no end of the answer."""
    return ("break", text)


def broken_in_a_call():
    """A Chat Completions stream that resets while it is writing a call's arguments."""
    return ("break_call", "")


def _chat_call_frames(model):
    chunk = {
        "id": "chatcmpl-retry",
        "object": "chat.completion.chunk",
        "created": 0,
        "model": model,
        "choices": [
            {
                "index": 0,
                "delta": {
                    "role": "assistant",
                    "tool_calls": [
                        {
                            "index": 0,
                            "id": "call_deck",
                            "type": "function",
                            "function": {"name": "make_deck", "arguments": '{"title": "Call'},
                        }
                    ],
                },
                "finish_reason": None,
            }
        ],
    }
    return [f"data: {json.dumps(chunk)}\n\n"], []


def _chat_frames(text, model):
    chunk = {
        "id": "chatcmpl-retry",
        "object": "chat.completion.chunk",
        "created": 0,
        "model": model,
        "choices": [{"index": 0, "delta": {"role": "assistant", "content": text}, "finish_reason": None}],
    }
    done = {**chunk, "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}
    return [f"data: {json.dumps(chunk)}\n\n"], [f"data: {json.dumps(done)}\n\n", "data: [DONE]\n\n"]


def _anthropic_frames(text, model):
    message = {"id": "msg_retry", "type": "message", "role": "assistant", "model": model, "stop_sequence": None}
    head = [
        ("message_start", {"type": "message_start", "message": {**message, "content": [], "stop_reason": None, "usage": {"input_tokens": 1, "output_tokens": 0}}}),
        ("content_block_start", {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}),
    ]
    if text:
        head.append(("content_block_delta", {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": text}}))
    tail = [
        ("content_block_stop", {"type": "content_block_stop", "index": 0}),
        ("message_delta", {"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence": None}, "usage": {"output_tokens": 1}}),
        ("message_stop", {"type": "message_stop"}),
    ]
    frame = lambda name, data: f"event: {name}\ndata: {json.dumps(data)}\n\n"  # noqa: E731
    return [frame(*event) for event in head], [frame(*event) for event in tail]


def _responses_frames(text, model):
    whole = responses_events(model, text).decode()
    frames = [frame + "\n\n" for frame in whole.split("\n\n") if frame]
    # Up to and including the text's delta, then the rest.
    return frames[:3], frames[3:]


def _gemini_frames(text, model):
    chunk = {
        "candidates": [{"content": {"parts": [{"text": text}], "role": "model"}, "finishReason": "STOP", "index": 0}],
        "usageMetadata": {"promptTokenCount": 1, "candidatesTokenCount": 1, "totalTokenCount": 2},
        "modelVersion": model,
    }
    return [f"data: {json.dumps(chunk)}\r\n\r\n"], []


class Provider:
    """A model provider on localhost that answers each request with the next reply in `script`."""

    def __init__(self):
        self.script = []
        self.requests = []

    def frames(self, path, text, model):
        if path.startswith("/v1/chat/completions"):
            return _chat_frames(text, model)
        if path.startswith("/v1/responses"):
            return _responses_frames(text, model)
        if path.startswith("/v1/messages"):
            return _anthropic_frames(text, model)
        return _gemini_frames(text, model)

    @contextmanager
    def serving(self):
        _install_loopback_socket_guard()
        provider = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                provider.requests.append(
                    {
                        "path": self.path,
                        "body": body,
                        "at": time.monotonic(),
                        "headers": {name.lower(): value for name, value in self.headers.items()},
                    }
                )
                reply = provider.script.pop(0) if provider.script else answer("unscripted")
                model = body.get("model") or self.path.split("/models/")[-1].split(":")[0]
                if reply[0] == "refuse":
                    _, status, error, headers = reply
                    data = json.dumps(error).encode()
                    self.send_response(status)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(data)))
                    for name, value in headers.items():
                        self.send_header(name.replace("_", "-"), str(value))
                    self.end_headers()
                    self.wfile.write(data)
                    return
                _, text = reply
                head, tail = (
                    _chat_call_frames(model)
                    if reply[0] == "break_call"
                    else provider.frames(self.path, text, model)
                )
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                for frame in head:
                    self.wfile.write(frame.encode())
                if reply[0] in ("break", "break_call"):
                    # A TCP reset part way, as OpenBot Cloud's engines read one (`ECONNRESET`).
                    self.wfile.flush()
                    time.sleep(0.05)
                    self.connection.setsockopt(
                        socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0)
                    )
                    self.connection.close()
                    self.close_connection = True
                    return
                for frame in tail:
                    self.wfile.write(frame.encode())

            def finish(self):
                try:
                    super().finish()
                except OSError:
                    pass  # A connection this handler reset on purpose.

            def log_message(self, *_args):
                return

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            server.server_close()
            thread.join()


@pytest.fixture
def provider():
    serving = Provider()
    with serving.serving() as base:
        serving.base = base
        yield serving


# Each provider the engine builds a client for, and the model it is chosen with.
def use_openai_chat(monkeypatch, base):
    monkeypatch.setenv("BOT_PROVIDER", "openai")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-synthetic")
    monkeypatch.setenv("OPENAI_BASE_URL", f"{base}/v1")
    return {"model": "gpt-5.2"}


def use_openai_responses(monkeypatch, base):
    use_openai_chat(monkeypatch, base)
    return {"model": "gpt-6.1-terra"}


def use_anthropic(monkeypatch, base):
    monkeypatch.setenv("BOT_PROVIDER", "anthropic")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-synthetic")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", base)
    return {"model": "claude-sonnet-5"}


def use_gemini(monkeypatch, base):
    monkeypatch.setenv("BOT_PROVIDER", "google")
    monkeypatch.setenv("GOOGLE_API_KEY", "synthetic-google")
    monkeypatch.setenv("GOOGLE_GENERATIVE_AI_BASE_URL", base)
    return {"model": "gemini-3.1-pro-preview"}


def custom(events, name):
    return [event["value"] for event in events if event["type"] == "CUSTOM" and event["name"] == name]


def said(events):
    return "".join(event["delta"] for event in events if event["type"] == "TEXT_MESSAGE_CONTENT")


def run_types(events):
    return [event["type"] for event in events if event["type"].startswith("RUN_")]


def recovered(events):
    """The run finished, having told the person it was reconnecting and then that it was back."""
    assert run_types(events) == ["RUN_STARTED", "RUN_FINISHED"], events
    types = [(event["type"], event.get("name")) for event in events]
    reconnecting = types.index(("CUSTOM", "openbot.reconnecting"))
    reconnected = types.index(("CUSTOM", "openbot.reconnected"))
    assert reconnecting < reconnected
    next_words = next(
        (
            index
            for index, event in enumerate(events)
            if index > reconnecting and event["type"] == "TEXT_MESSAGE_CONTENT"
        ),
        len(events),
    )
    assert reconnected <= next_words, "back before the next try's words"
    return events


@pytest.mark.asyncio
async def test_a_passing_429_is_asked_again_after_the_wait_the_provider_asked_for(
    provider, monkeypatch
):
    choice = use_openai_chat(monkeypatch, provider.base)
    provider.script = [refuse(OPENAI_RATE_LIMIT, retry_after_ms=250), answer("answered")]

    events = recovered(await run(run_body(model=choice)))

    assert len(provider.requests) == 2
    assert provider.requests[1]["at"] - provider.requests[0]["at"] >= 0.25, "the wait was kept to"
    assert custom(events, "openbot.reconnecting") == [
        {"attempt": 1, "attempts": 10, "retryInMs": 250}
    ]
    assert said(events) == "answered"


@pytest.fixture
def waits(monkeypatch):
    """The waits a step kept to between tries, each taken at once: a test of a provider that asks
    for ten seconds, or ninety, does not wait them. Only the retry loop's own sleep."""
    kept = []

    async def sleep(seconds):
        kept.append(seconds)

    monkeypatch.setattr(model_retries, "asyncio", SimpleNamespace(sleep=sleep))
    return kept


@pytest.mark.asyncio
async def test_a_gemini_per_minute_limit_is_a_throttle_asked_again_after_the_wait_it_asked_for(
    provider, monkeypatch, waits
):
    """Gemini answers every limit with "please check your plan and billing details"; its
    QuotaFailure says this one is per minute, and its RetryInfo how long to wait. Found on OpenBot
    Cloud, 2026-12-09: read as out of credit, it was never asked again."""
    choice = use_gemini(monkeypatch, provider.base)
    provider.script = [
        refuse(
            provider_answer(
                "Gemini, a per-minute token limit on a paid tier (said as 'billing details', "
                "and is a throttle)"
            )
        ),
        answer("answered"),
    ]

    events = recovered(await run(run_body(model=choice)))

    assert len(provider.requests) == 2
    assert waits == [10.0], "Google's retryDelay was kept to"
    [waiting] = custom(events, "openbot.reconnecting")
    assert waiting == {"attempt": 1, "attempts": 10, "retryInMs": 10_000}
    [snapshot] = [event for event in events if event["type"] == "MESSAGES_SNAPSHOT"]
    assert snapshot["messages"][-1]["content"] == "answered"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("unattended", "waited"), [(True, True), (None, False)], ids=["unattended", "attended"]
)
async def test_a_run_nobody_watches_waits_out_a_longer_wait_than_one_somebody_watches(
    provider, monkeypatch, waits, unattended, waited
):
    """A provider asking for 90 s: an unattended run (a routine, a task) waits it out, up to five
    minutes; a run somebody is watching tells them after a minute."""
    choice = use_openai_chat(monkeypatch, provider.base)
    provider.script = [refuse(OPENAI_RATE_LIMIT, retry_after=90), answer("answered")]
    body = run_body(model=choice)
    if unattended is not None:
        body["forwardedProps"]["openbotUnattended"] = unattended

    events = await run(body)

    if waited:
        recovered(events)
        assert waits == [90.0]
        assert len(provider.requests) == 2
        assert said(events) == "answered"
    else:
        assert run_types(events) == ["RUN_STARTED", "RUN_ERROR"]
        assert waits == []
        assert len(provider.requests) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("use", "refusal"),
    [
        (use_anthropic, ANTHROPIC_OVERLOADED),
        (use_openai_chat, OPENAI_UNAVAILABLE),
        (use_openai_responses, OPENAI_SERVER_ERROR),
        (use_gemini, GEMINI_UNAVAILABLE),
    ],
    ids=["anthropic-529", "openai-503", "responses-500", "gemini-503"],
)
async def test_an_overloaded_or_failing_provider_is_asked_again(provider, monkeypatch, use, refusal):
    choice = use(monkeypatch, provider.base)
    provider.script = [refuse(refusal), answer("answered")]

    events = recovered(await run(run_body(model=choice)))

    assert len(provider.requests) == 2
    # Every call says this engine retries its own, so OpenBot's model gateway passes the answer
    # through rather than asking again too: one owner of retries.
    assert [request["headers"].get("x-openbot-retries") for request in provider.requests] == [
        "own",
        "own",
    ]
    # The thread's answer. (A Gemini step's words reach the stream only in the snapshot: the AG-UI
    # integration streams no text from its content parts, retried or not.)
    [snapshot] = [event for event in events if event["type"] == "MESSAGES_SNAPSHOT"]
    assert snapshot["messages"][-1]["content"] == "answered"
    [waiting] = custom(events, "openbot.reconnecting")
    assert (waiting["attempt"], waiting["attempts"]) == (1, 10)


@pytest.mark.asyncio
async def test_the_chatgpt_plan_is_asked_again_after_its_backend_fails(monkeypatch, tmp_path):
    auth_file = tmp_path / "chatgpt-auth.json"
    _write_synthetic_chatgpt_store(auth_file)
    monkeypatch.setenv("CHATGPT_AUTH_FILE", str(auth_file))
    asked = []
    send = httpx2.AsyncClient.send

    async def codex(client, request, **kwargs):
        if request.url.host != "chatgpt.com":
            return await send(client, request, **kwargs)
        body = json.loads(request.content)
        asked.append(body)
        if len(asked) == 1:
            return httpx2.Response(
                502, json={"detail": "Upstream unavailable"}, request=request
            )
        return httpx2.Response(
            200,
            content=responses_events(body["model"], "answered on the plan"),
            headers={"content-type": "text/event-stream"},
            request=request,
        )

    monkeypatch.setattr(httpx2.AsyncClient, "send", codex)

    events = recovered(await run(run_body(model={"model": "gpt-5.6-sol"})))

    assert len(asked) == 2
    assert said(events) == "answered on the plan"


@pytest.mark.asyncio
@pytest.mark.parametrize("use", [use_openai_chat, use_anthropic], ids=["openai", "anthropic"])
async def test_a_connection_dropped_before_any_words_is_asked_again(provider, monkeypatch, use):
    choice = use(monkeypatch, provider.base)
    provider.script = [broken(), answer("answered")]

    events = recovered(await run(run_body(model=choice)))

    assert len(provider.requests) == 2
    assert said(events) == "answered"
    # Nothing was said, so the step is asked as it was: no continuation.
    assert provider.requests[1]["body"]["messages"] == provider.requests[0]["body"]["messages"]


@pytest.mark.asyncio
async def test_a_stream_that_breaks_while_writing_a_call_is_not_asked_again_here(provider, monkeypatch):
    """Claude Code doesn't re-run a request once a tool call has started: the run ends at once, and
    the server carries it on from where it was (run-carry-on.ts), as for the built-in Bot. Found in
    the live provider-errors journey, 2026-12-10: ten tries of a call that broke every time ran the
    person's wait out before that carry-on."""
    choice = use_openai_chat(monkeypatch, provider.base)
    provider.script = [broken_in_a_call(), answer("never asked")]

    events = await run(run_body(model=choice))

    assert len(provider.requests) == 1
    assert custom(events, "openbot.reconnecting") == []
    assert run_types(events)[-1] == "RUN_ERROR"
    # And it says it made no retry of its own (`retryCount: 0`, retry-details.ts), so the server's
    # carry-on owns it while a person watches too, rather than leaving it to retries never made.
    # Before, it said nothing, the server read this engine as one that had retried, and a server
    # error part way through a call ended the turn until the person pressed Continue.
    ended = [event for event in events if event.get("type") == "RUN_ERROR"][-1]
    assert (ended.get("metadata") or {}).get("retryCount") == 0


@pytest.mark.asyncio
async def test_a_timeout_is_asked_again(provider, monkeypatch):
    """httpx raises `ReadTimeout` when the provider sends nothing in the client's time."""
    choice = use_openai_chat(monkeypatch, provider.base)
    provider.script = [answer("answered")]
    send = httpx2.AsyncClient.send
    timed_out = []

    async def slow_once(client, request, **kwargs):
        if not timed_out:
            timed_out.append(str(request.url))
            raise httpx2.ReadTimeout("timed out", request=request)
        return await send(client, request, **kwargs)

    monkeypatch.setattr(httpx2.AsyncClient, "send", slow_once)

    events = recovered(await run(run_body(model=choice)))

    assert len(timed_out) == 1 and len(provider.requests) == 1
    assert said(events) == "answered"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("use", "reply", "code"),
    [
        (use_openai_chat, refuse(OPENAI_NO_QUOTA), "OPENBOT_MODEL_BILLING"),
        (use_anthropic, refuse(ANTHROPIC_NO_CREDIT), "OPENBOT_MODEL_BILLING"),
        # No quota at all for the model: a 429 that no wait brings back.
        (
            use_gemini,
            refuse(
                provider_answer(
                    "Gemini, the free tier's per-day limits with no quota at all for the model"
                )
            ),
            "OPENBOT_MODEL_BILLING",
        ),
        (use_openai_chat, refuse(OPENAI_BAD_KEY), "OPENBOT_MODEL_AUTH_REQUIRED"),
        # Whoever answered said not to ask again.
        (use_openai_chat, refuse(OPENAI_UNAVAILABLE, x_should_retry="false"), "OPENBOT_MODEL_REFUSED"),
    ],
    ids=[
        "openai-out-of-quota",
        "anthropic-out-of-credit",
        "gemini-no-quota",
        "bad-key",
        "x-should-retry-false",
    ],
)
async def test_a_refusal_asking_again_cannot_change_is_asked_once(
    provider, monkeypatch, use, reply, code
):
    choice = use(monkeypatch, provider.base)
    # An answer waits behind it: a retry would have found it.
    provider.script = [reply, answer("never reached")]

    events = await run(run_body(model=choice))

    assert len(provider.requests) == 1
    assert run_types(events) == ["RUN_STARTED", "RUN_ERROR"]
    assert events[-1]["code"] == code
    assert not custom(events, "openbot.reconnecting")


@pytest.mark.asyncio
async def test_a_wait_longer_than_a_minute_is_told_not_waited_out(provider, monkeypatch, waits):
    choice = use_openai_chat(monkeypatch, provider.base)
    provider.script = [refuse(OPENAI_RATE_LIMIT, retry_after=120), answer("never reached")]

    events = await run(run_body(model=choice))

    # Not waited out: the retry loop kept no wait at all (read off its own sleep, not the wall
    # clock, which a slow runner stretches), and asked once.
    assert waits == []
    assert not custom(events, "openbot.reconnecting")
    assert len(provider.requests) == 1
    assert run_types(events) == ["RUN_STARTED", "RUN_ERROR"]
    # The provider's own words reach the person.
    assert "Rate limit reached" in events[-1]["message"]
    # And the wait it asked for, and that nothing was retried, as any Bot says them
    # (docs/agent-frameworks.md, "Errors and retries"), so OpenBot says it rather than guess.
    assert events[-1]["metadata"]["retryAfterMs"] == 120_000
    assert events[-1]["metadata"]["retryCount"] == 0


@pytest.mark.asyncio
async def test_a_provider_that_keeps_failing_is_asked_ten_times_more_at_most(provider, monkeypatch):
    choice = use_openai_chat(monkeypatch, provider.base)
    provider.script = [refuse(OPENAI_UNAVAILABLE) for _ in range(20)]

    events = await run(run_body(model=choice))

    assert len(provider.requests) == 11, "the first call and ten more"
    assert [wait["attempt"] for wait in custom(events, "openbot.reconnecting")] == list(range(1, 11))
    assert run_types(events) == ["RUN_STARTED", "RUN_ERROR"]
    # Its ten retries said on the RUN_ERROR: OpenBot never retries on top while a person watches.
    assert events[-1]["metadata"]["retryCount"] == 10


@pytest.mark.asyncio
async def test_a_passing_429_is_asked_again_ten_times_at_most(provider, monkeypatch):
    """Claude Code's ten, for a throttle as for every other passing failure."""
    choice = use_openai_chat(monkeypatch, provider.base)
    provider.script = [refuse(OPENAI_RATE_LIMIT, retry_after_ms=1) for _ in range(20)]

    events = await run(run_body(model=choice))

    assert len(provider.requests) == 11, "the first call and ten more"
    assert [wait["attempts"] for wait in custom(events, "openbot.reconnecting")] == [10] * 10
    assert run_types(events) == ["RUN_STARTED", "RUN_ERROR"]


@pytest.mark.asyncio
async def test_a_run_the_server_retries_itself_is_asked_once(provider, monkeypatch):
    choice = use_openai_chat(monkeypatch, provider.base)
    provider.script = [refuse(OPENAI_UNAVAILABLE), answer("never reached")]

    events = await run(run_body(model=choice, send_once=True))

    assert len(provider.requests) == 1
    assert run_types(events) == ["RUN_STARTED", "RUN_ERROR"]
    assert not custom(events, "openbot.reconnecting")


@pytest.mark.asyncio
@pytest.mark.parametrize("use", [use_openai_chat, use_anthropic], ids=["openai", "anthropic"])
async def test_a_stream_that_breaks_after_words_carries_on_without_saying_them_twice(
    provider, monkeypatch, use
):
    choice = use(monkeypatch, provider.base)
    provider.script = [broken("Hello, "), answer("world.")]

    events = recovered(await run(run_body(model=choice)))

    assert said(events) == "Hello, world."
    # One message on the person's screen, carried on under the same id.
    started = [event for event in events if event["type"] == "TEXT_MESSAGE_START"]
    assert len({event["messageId"] for event in started}) == 1, started
    # Asked again with what it said and Anthropic's way to carry on.
    messages = provider.requests[1]["body"]["messages"]
    assert messages[-2]["role"] == "assistant"
    assert json.dumps(messages[-2]["content"]).count("Hello, ") == 1
    assert messages[-1]["role"] == "user"
    assert CONTINUE in json.dumps(messages[-1]["content"])
    # In the person's role, but marked as the app's, never the person's (shared/app_note.py).
    assert is_app_note({"role": "user", "content": messages[-1]["content"]})
    # The thread keeps the whole answer once.
    [snapshot] = [event for event in events if event["type"] == "MESSAGES_SNAPSHOT"]
    reply = snapshot["messages"][-1]
    assert reply["role"] == "assistant"
    assert json.dumps(reply["content"]).count("Hello, ") == 1
    assert "world." in json.dumps(reply["content"])
    assert reply["id"] == started[0]["messageId"]

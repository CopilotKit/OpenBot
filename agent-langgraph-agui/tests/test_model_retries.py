"""A model call that fails for a passing reason is asked again, and the turn carries on.

Every check goes through the production AG-UI endpoint, with the engine's real model client
pointed at aimock (`model_answers.py`), which answers as the real provider does: its status, its
JSON error body and its headers (`retry-after-ms`, `retry-after`, `x-should-retry`) verbatim, its
streamed answer in the provider's wire format, and a connection that drops part way through one.
The ChatGPT plan's backend, whose address the client pins, is reached at aimock the same way, from
the HTTP client's send.

The policy is the one every engine reads (shared/model-retry.json, through shared/model_retry.py);
test_shared_retry_policy.py holds its reading to real provider answers. These hold this engine to it
end to end.
"""

import json
import sys
from contextlib import ExitStack
from pathlib import Path
from types import SimpleNamespace

import httpx2
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from model_answers import answering, in_turn, reach_pinned_hosts, verbatim
from test_model_choice import TOKEN, run, run_body
from test_provider_boundaries import _write_synthetic_chatgpt_store

from src import model_retries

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
    """A fixture answer as the provider sent it: its status and its JSON body."""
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


# Each reply is what aimock answers one request with, on the wire the test's provider speaks.


def refuse(refusal, **headers):
    """The provider's refusal, verbatim: its status, its JSON body, and `headers` (`retry_after_ms`
    is sent as `retry-after-ms`)."""
    status, body = refusal
    sent = {name.replace("_", "-"): str(value) for name, value in headers.items()}
    return lambda wire: verbatim(status, body, sent)


def answer(text):
    return lambda wire: {"response": {"content": text}}


# The frames each wire sends before an answer's first words: Chat Completions' role chunk;
# Messages' message_start and content_block_start.
BEFORE_WORDS = {"openai-chat": 1, "anthropic": 2}


def broken(text=""):
    """A stream whose connection drops part way, after `text`: no finish, no end of the answer.
    Without `text`, it drops before any words."""

    def on(wire):
        return {
            "response": {"content": text or "never heard"},
            "chunkSize": 10_000,
            "truncateAfterChunks": BEFORE_WORDS[wire] + (1 if text else 0),
        }

    return on


def broken_in_a_call():
    """A Chat Completions stream that drops while it is writing a call's arguments: its role chunk,
    the call's name, then the first piece of its arguments."""
    return lambda wire: {
        "response": {
            "toolCalls": [{"name": "make_deck", "arguments": json.dumps({"title": "Call deck"})}]
        },
        "chunkSize": 8,
        "truncateAfterChunks": 3,
    }


# Each provider the engine builds a client for, the model it is chosen with, and aimock's wire.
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


WIRE = {
    use_openai_chat: "openai-chat",
    use_openai_responses: "openai-responses",
    use_anthropic: "anthropic",
    use_gemini: "gemini",
}


class Answers:
    """`serve(use, *replies)`: aimock answering the Nth model request with the Nth reply, on
    `use`'s provider, and the engine's client pointed at it; returns the run's model choice. A
    request past the last reply is refused (aimock, strict). `requests`: what aimock was sent."""

    def __init__(self, monkeypatch, stack):
        self._monkeypatch = monkeypatch
        self._stack = stack
        self._served = None

    def serve(self, use, *replies):
        wire = WIRE[use]
        fixtures = in_turn(*(reply(wire) for reply in replies))
        self._served = self._stack.enter_context(answering(fixtures))
        return use(self._monkeypatch, self._served.url)

    @property
    def requests(self):
        return self._served.requests


@pytest.fixture
def provider(monkeypatch):
    with ExitStack() as stack:
        yield Answers(monkeypatch, stack)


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
    choice = provider.serve(
        use_openai_chat, refuse(OPENAI_RATE_LIMIT, retry_after_ms=250), answer("answered")
    )

    events = recovered(await run(run_body(model=choice)))

    asked = provider.requests
    assert [request["status"] for request in asked] == [429, 200]
    assert asked[1]["at"] - asked[0]["at"] >= 0.25, "the wait was kept to"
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
    choice = provider.serve(
        use_gemini,
        refuse(
            provider_answer(
                "Gemini, a per-minute token limit on a paid tier (said as 'billing details', "
                "and is a throttle)"
            )
        ),
        answer("answered"),
    )

    events = recovered(await run(run_body(model=choice)))

    assert [request["status"] for request in provider.requests] == [429, 200]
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
    choice = provider.serve(
        use_openai_chat, refuse(OPENAI_RATE_LIMIT, retry_after=90), answer("answered")
    )
    body = run_body(model=choice)
    if unattended is not None:
        body["forwardedProps"]["openbotUnattended"] = unattended

    events = await run(body)

    if waited:
        recovered(events)
        assert waits == [90.0]
        assert [request["status"] for request in provider.requests] == [429, 200]
        assert said(events) == "answered"
    else:
        assert run_types(events) == ["RUN_STARTED", "RUN_ERROR"]
        assert waits == []
        assert [request["status"] for request in provider.requests] == [429]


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
    choice = provider.serve(use, refuse(refusal), answer("answered"))

    events = recovered(await run(run_body(model=choice)))

    asked = provider.requests
    assert [request["status"] for request in asked] == [refusal[0], 200]
    # Asked on the provider's own route both times: the retry is this engine's, not a fallback.
    assert len({request["path"].split("?")[0] for request in asked}) == 1
    # Every call says this engine retries its own, so OpenBot's model gateway passes the answer
    # through rather than asking again too: one owner of retries.
    assert [request["headers"].get("x-openbot-retries") for request in asked] == ["own", "own"]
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
    # The Codex backend's own answer to a failure upstream of it, then its streamed answer.
    replies = in_turn(
        verbatim(502, {"detail": "Upstream unavailable"}), {"response": {"content": "answered on the plan"}}
    )

    with answering(replies) as backend:
        reach_pinned_hosts(monkeypatch, backend)
        events = recovered(await run(run_body(model={"model": "gpt-5.6-sol"})))

    assert backend.targeted == ["https://chatgpt.com/backend-api/codex/responses"] * 2
    assert [request["status"] for request in backend.requests] == [502, 200]
    assert said(events) == "answered on the plan"


@pytest.mark.asyncio
@pytest.mark.parametrize("use", [use_openai_chat, use_anthropic], ids=["openai", "anthropic"])
async def test_a_connection_dropped_before_any_words_is_asked_again(provider, monkeypatch, use):
    choice = provider.serve(use, broken(), answer("answered"))

    events = recovered(await run(run_body(model=choice)))

    asked = provider.requests
    assert len(asked) == 2
    assert said(events) == "answered"
    # Nothing was said, so the step is asked as it was: no continuation.
    assert asked[1]["body"]["messages"] == asked[0]["body"]["messages"]


@pytest.mark.asyncio
async def test_a_stream_that_breaks_while_writing_a_call_is_not_asked_again_here(provider, monkeypatch):
    """Claude Code doesn't re-run a request once a tool call has started: the run ends at once, and
    the server carries it on from where it was (run-carry-on.ts), as for the built-in Bot. Found in
    the live provider-errors journey, 2026-12-10: ten tries of a call that broke every time ran the
    person's wait out before that carry-on."""
    choice = provider.serve(use_openai_chat, broken_in_a_call(), answer("never asked"))

    events = await run(run_body(model=choice))

    assert len(provider.requests) == 1
    # The call had begun on the person's screen before the stream broke.
    assert [event["toolCallName"] for event in events if event["type"] == "TOOL_CALL_START"] == [
        "make_deck"
    ]
    assert custom(events, "openbot.reconnecting") == []
    assert run_types(events)[-1] == "RUN_ERROR"


@pytest.mark.asyncio
async def test_a_timeout_is_asked_again(provider, monkeypatch):
    """httpx raises `ReadTimeout` when the provider sends nothing in the client's time."""
    choice = provider.serve(use_openai_chat, answer("answered"))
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
    # An answer waits behind it: a retry would have found it.
    choice = provider.serve(use, reply, answer("never reached"))

    events = await run(run_body(model=choice))

    assert len(provider.requests) == 1
    assert run_types(events) == ["RUN_STARTED", "RUN_ERROR"]
    assert events[-1]["code"] == code
    assert not custom(events, "openbot.reconnecting")


@pytest.mark.asyncio
async def test_a_wait_longer_than_a_minute_is_told_not_waited_out(provider, monkeypatch, waits):
    choice = provider.serve(
        use_openai_chat, refuse(OPENAI_RATE_LIMIT, retry_after=120), answer("never reached")
    )

    events = await run(run_body(model=choice))

    # Not waited out: the retry loop kept no wait at all (read off its own sleep, not the wall
    # clock, which a slow runner stretches), and asked once.
    assert waits == []
    assert not custom(events, "openbot.reconnecting")
    assert len(provider.requests) == 1
    assert run_types(events) == ["RUN_STARTED", "RUN_ERROR"]
    # The provider's own words reach the person.
    assert OPENAI_RATE_LIMIT[1]["error"]["message"] in events[-1]["message"]


@pytest.mark.asyncio
async def test_a_provider_that_keeps_failing_is_asked_ten_times_more_at_most(provider, monkeypatch):
    # One refusal more than the tries: an eleventh retry would find it rather than aimock's own
    # refusal of a request it has no answer for.
    choice = provider.serve(use_openai_chat, *[refuse(OPENAI_UNAVAILABLE) for _ in range(12)])

    events = await run(run_body(model=choice))

    assert len(provider.requests) == 11, "the first call and ten more"
    assert [wait["attempt"] for wait in custom(events, "openbot.reconnecting")] == list(range(1, 11))
    assert run_types(events) == ["RUN_STARTED", "RUN_ERROR"]


@pytest.mark.asyncio
async def test_a_passing_429_is_asked_again_ten_times_at_most(provider, monkeypatch):
    """Claude Code's ten, for a throttle as for every other passing failure."""
    choice = provider.serve(
        use_openai_chat, *[refuse(OPENAI_RATE_LIMIT, retry_after_ms=1) for _ in range(12)]
    )

    events = await run(run_body(model=choice))

    assert len(provider.requests) == 11, "the first call and ten more"
    assert [wait["attempts"] for wait in custom(events, "openbot.reconnecting")] == [10] * 10
    assert run_types(events) == ["RUN_STARTED", "RUN_ERROR"]


@pytest.mark.asyncio
async def test_a_run_the_server_retries_itself_is_asked_once(provider, monkeypatch):
    choice = provider.serve(use_openai_chat, refuse(OPENAI_UNAVAILABLE), answer("never reached"))

    events = await run(run_body(model=choice, send_once=True))

    assert len(provider.requests) == 1
    assert run_types(events) == ["RUN_STARTED", "RUN_ERROR"]
    assert not custom(events, "openbot.reconnecting")


@pytest.mark.asyncio
@pytest.mark.parametrize("use", [use_openai_chat, use_anthropic], ids=["openai", "anthropic"])
async def test_a_stream_that_breaks_after_words_carries_on_without_saying_them_twice(
    provider, monkeypatch, use
):
    choice = provider.serve(use, broken("Hello, "), answer("world."))

    events = recovered(await run(run_body(model=choice)))

    assert said(events) == "Hello, world."
    # One message on the person's screen, carried on under the same id.
    started = [event for event in events if event["type"] == "TEXT_MESSAGE_START"]
    assert len({event["messageId"] for event in started}) == 1, started
    # Asked again with what it said and Anthropic's way to carry on.
    messages = provider.requests[1]["body"]["messages"]
    assert messages[-2]["role"] == "assistant"
    assert words(messages[-2]["content"]) == "Hello, "
    assert messages[-1]["role"] == "user"
    assert words(messages[-1]["content"]) == CONTINUE
    # The thread keeps the whole answer once.
    [snapshot] = [event for event in events if event["type"] == "MESSAGES_SNAPSHOT"]
    reply = snapshot["messages"][-1]
    assert reply["role"] == "assistant"
    assert words(reply["content"]) == "Hello, world."
    assert reply["id"] == started[0]["messageId"]


def words(content):
    """A message's text, as a string or as content blocks."""
    if isinstance(content, str):
        return content
    return "".join(block.get("text", "") for block in content if block.get("type") == "text")

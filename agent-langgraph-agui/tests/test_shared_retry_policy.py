"""The one retry policy, held to real provider answers, as this engine reads it.

Every reader of shared/model-retry.json gives each answer in shared/fixtures/provider-answers.json
the same class: shared/tests/model-retry.test.ts for TypeScript (the built-in Bot, the LangGraph
TypeScript engine, the model gateway), this file for Python. Each answer is read as the provider gave
it, and as each Python SDK this engine runs on throws it: OpenAI's and Anthropic's `APIStatusError`
built by the SDK's own client from the response, and google-genai's `APIError` from its own
`raise_for_response`. A wrong class is a run that fails when it could have waited, or a run that
hammers a provider that will never say yes.
"""

import json
import socket
import sys
from datetime import datetime, timezone
from pathlib import Path

import anthropic
import httpx2
import openai
import pytest
from google.genai import errors as google_errors

SHARED = Path(__file__).resolve().parents[2] / "shared"
sys.path.insert(0, str(SHARED))

from model_retry import (  # noqa: E402
    OVERLOADS_BEFORE_FALLBACK,
    RETRIES,
    RETRY_POLICY,
    OverloadStreak,
    Passing,
    Retries,
    asked_wait_ms,
    asks_again_on_overload,
    is_overloaded_answer,
    is_overloaded_failure,
    is_overloaded_stream_error,
    passing_failure,
    sort_model_failure,
    sort_provider_answer,
    tries_for,
    use_retry_timing,
)

FIXTURES = json.loads((SHARED / "fixtures" / "provider-answers.json").read_text())["answers"]
NOW = lambda: datetime(2026, 12, 9, 12, tzinfo=timezone.utc).timestamp()  # noqa: E731


def expected(answer):
    """The fixture's class, in this reader's spelling (`asked_ms` for `askedMs`)."""
    out = dict(answer["expect"])
    if "askedMs" in out:
        out["asked_ms"] = out.pop("askedMs")
    return out


def response(answer):
    request = httpx2.Request("POST", "https://provider.example/v1/messages")
    return httpx2.Response(
        answer["status"],
        headers=answer["headers"],
        content=answer["body"].encode(),
        request=request,
    )


def openai_error(answer):
    return openai.AsyncOpenAI(api_key="sk-synthetic")._make_status_error_from_response(
        response(answer)
    )


def anthropic_error(answer):
    return anthropic.AsyncAnthropic(api_key="sk-ant-synthetic")._make_status_error_from_response(
        response(answer)
    )


def google_error(answer):
    try:
        google_errors.APIError.raise_for_response(response(answer))
    except google_errors.APIError as error:
        return error
    raise AssertionError("google-genai raised nothing for an error status")


@pytest.mark.parametrize("answer", FIXTURES, ids=[answer["name"] for answer in FIXTURES])
def test_every_provider_answer_we_have_met_is_sorted_the_same_way(answer):
    want = expected(answer)
    assert (
        sort_provider_answer(answer["status"], answer["headers"], answer["body"], now=NOW).as_dict()
        == want
    )
    # The same answer, as each SDK this engine runs on throws it.
    for build in (openai_error, anthropic_error, google_error):
        assert sort_model_failure(build(answer), NOW).as_dict() == want, build.__name__


@pytest.mark.parametrize("answer", FIXTURES, ids=[answer["name"] for answer in FIXTURES])
def test_every_provider_answer_is_read_as_an_overload_or_not_as_the_typescript_reader_does(answer):
    # The same fixtures shared/tests/model-overload.test.ts holds the TypeScript reader to.
    want = answer.get("overloaded") is True
    assert is_overloaded_answer(answer["status"], answer["body"]) is want
    for build in (openai_error, anthropic_error, google_error):
        assert is_overloaded_failure(build(answer)) is want, build.__name__


def test_an_overload_in_a_stream_and_a_busy_429():
    event = (
        'event: error\ndata: {"type":"error","error":{"type":"overloaded_error",'
        '"message":"Overloaded"}}\n\n'
    )
    assert is_overloaded_stream_error(event)
    assert not is_overloaded_stream_error(
        'data: {"type":"content_block_delta","delta":{"text":"the servers were overloaded"}}'
    )
    assert not is_overloaded_answer(429, "the model is overloaded with requests")


def test_an_error_part_way_through_a_stream_that_gives_its_status_as_its_code():
    # As OpenAI's SDK raises an error event from a stream: no status, the event's error as its body.
    def streamed(error):
        request = httpx2.Request("POST", "https://provider.example/v1/chat/completions")
        return openai.APIError(str(error.get("message")), request, body=error)

    # Google's, OpenRouter's, and LiteLLM's proxy's (the status as a string, the type as None).
    for error in (
        {"code": 503, "message": "The model is overloaded. Please try again later."},
        {"code": 502, "message": "Provider returned error"},
        {"message": "upstream connect error", "type": "None", "param": "None", "code": "500"},
    ):
        assert passing_failure(streamed(error), NOW) is not None, error
    assert passing_failure(
        streamed({"code": 429, "message": "Resource has been exhausted (e.g. check quota)."}), NOW
    ) == Passing("throttled")
    assert passing_failure(
        streamed({"code": 400, "message": "Request contains an invalid argument."}), NOW
    ) is None


def test_a_background_call_gives_up_on_an_overload_and_three_in_a_row_are_due_a_fallback():
    assert asks_again_on_overload("foreground", 9)
    assert not asks_again_on_overload("background", 0)
    assert OVERLOADS_BEFORE_FALLBACK == 3
    streak = OverloadStreak()
    assert [streak.saw(seen) for seen in (True, True, False, True, True, True)] == [
        False,
        False,
        False,
        False,
        False,
        True,
    ]


def test_a_throttle_is_asked_again_ten_times_from_half_a_second_to_32_seconds_apart():
    assert RETRIES == 10
    assert tries_for("throttled") == 10
    # Claude Code's own timing, not the milliseconds the other tests in this engine wait.
    restore = use_retry_timing(
        first_wait_ms=RETRY_POLICY["firstWaitMs"], longest_wait_ms=RETRY_POLICY["longestWaitMs"]
    )
    try:
        tries = Retries("attended", lambda: 0.5)
        waits = []
        while (following := tries.next(Passing("throttled"))) is not None:
            waits.append(following.wait_ms)
            assert following.attempts == 10
    finally:
        restore()
    assert waits == [500, 1000, 2000, 4000, 8000, 16000, 32000, 32000, 32000, 32000]


def test_a_person_watching_is_told_of_a_wait_over_a_minute_and_an_unattended_run_waits_five():
    attended = Retries("attended")
    assert attended.next(Passing("throttled", 45_000)).wait_ms == 45_000
    assert attended.next(Passing("throttled", 90_000)) is None
    unattended = Retries("unattended")
    assert unattended.next(Passing("throttled", 90_000)).wait_ms == 90_000
    assert unattended.next(Passing("throttled", 301_000)) is None


def test_a_wait_of_zero_is_no_wait_asked_for_and_the_call_backs_off():
    # Google's per-minute token limit answers `"retryDelay": "0s"`: ten tries went in a second.
    restore = use_retry_timing(
        first_wait_ms=RETRY_POLICY["firstWaitMs"], longest_wait_ms=RETRY_POLICY["longestWaitMs"]
    )
    try:
        tries = Retries("attended", lambda: 0.5)
        assert tries.next(Passing("throttled", 0)).wait_ms == 500
        assert tries.next(Passing("throttled", 0)).wait_ms == 1000
    finally:
        restore()


def test_a_providers_wait_is_read_from_its_headers_and_from_its_words():
    assert asked_wait_ms({"Retry-After": "12"}, "") == 12_000
    assert asked_wait_ms(httpx2.Headers({"retry-after-ms": "250"}), "") == 250
    assert asked_wait_ms({}, "Please retry in 326.436226ms.") == 327
    assert asked_wait_ms({}, "Please try again in 7m12s.") == 432_000
    assert asked_wait_ms({}, "please slow down and try again after 2 seconds.") == 2000


def test_the_connection_itself():
    request = httpx2.Request("POST", "https://provider.example/v1/chat/completions")
    # No answer in the client's time: a stall, asked again once, as Claude Code does.
    try:
        try:
            raise httpx2.ReadTimeout("timed out", request=request)
        except httpx2.ReadTimeout as timeout:
            raise openai.APITimeoutError(request=request) from timeout
    except openai.APITimeoutError as error:
        assert passing_failure(error) == Passing("stalled")
    assert tries_for("stalled") == 1
    # A reset part way through the answer: asked again.
    try:
        try:
            raise ConnectionResetError(54, "Connection reset by peer")
        except ConnectionResetError as reset:
            raise httpx2.ReadError("[Errno 54] Connection reset by peer", request=request) from reset
    except httpx2.ReadError as error:
        assert passing_failure(error) == Passing("dropped")
    # A resolver that could not answer for now, and an address that does not exist.
    assert passing_failure(socket.gaierror(socket.EAI_AGAIN, "try again")) == Passing("unreached")
    assert passing_failure(socket.gaierror(socket.EAI_NONAME, "not known")) is None
    # Anthropic's overloaded error part way through a stream that began with a 200.
    streamed = anthropic.AsyncAnthropic(api_key="sk-ant-synthetic")._make_status_error(
        "Overloaded",
        body={"type": "error", "error": {"type": "overloaded_error", "message": "Overloaded"}},
        response=httpx2.Response(200, request=request),
    )
    assert sort_model_failure(streamed).as_dict() == {"class": "temporary", "kind": "server"}

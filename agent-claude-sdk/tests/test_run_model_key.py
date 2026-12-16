"""Claude Code calls OpenBot's model gateway with the token of the run, in its organization.

One harness serves every organization of an OpenBot, and the key in its environment is the
deployment's gateway token, which names one organization. The server sends each run a token of its
own (`openbotModelRoute`). Claude Code makes the model calls from a process of its own, so a query
on the gateway sends them back through this harness, which passes each on with the newest token a
run of that thread brought (`src/run_model_proxy.py`). A run with no token, and an address that is
not the gateway's, are given what they always were.

These run the real Claude Code this harness ships, through the harness's own routes on a real port
(Claude Code dials it), against a local stand-in for the gateway's Anthropic wire.
"""

import importlib
import json
import logging
import socket
import sys
import threading
import time
from pathlib import Path

import httpx
import pytest
import uvicorn

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from harness_contract import (
    DEPLOYMENT_KEY,
    FRESH_KEY,
    REFRESH_KEY,
    RUN_KEY,
    PassGate,
    fake_provider,
    gateway_environment,
    run_events,
)

TOKEN = "valid-test-token"
LATER_KEY = "obgw_contract-later-run-token"


def _listener() -> socket.socket:
    """A socket on 127.0.0.1, port 0, kept bound until the server takes it, so the port is never
    free for another process."""
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    return listener


def _serve(app, listener):
    # As the image runs it (Dockerfile): uvicorn's defaults, which write an access log line for
    # every request, its path included.
    server = uvicorn.Server(uvicorn.Config(app))
    thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
    thread.start()
    deadline = time.monotonic() + 10
    while not server.started and time.monotonic() < deadline:
        time.sleep(0.01)
    return server, thread


def _run(port, thread, key=None, *, refresh=None, finished=True, send_once=True):
    props = {"openbotSendOnce": True} if send_once else {}
    if key:
        props["openbotModelRoute"] = {
            "via": "anthropic",
            "token": key,
            **({"refresh": refresh} if refresh else {}),
        }
        props["openbotOrganization"] = "contract-organization"
    response = httpx.post(
        f"http://127.0.0.1:{port}/",
        headers={"x-openbot-agent-token": TOKEN, "accept": "text/event-stream"},
        json={
            "threadId": thread,
            "runId": f"run-{time.monotonic_ns()}",
            "state": {},
            "messages": [{"id": f"user-{time.monotonic_ns()}", "role": "user", "content": "Hello?"}],
            "tools": [],
            "context": [],
            "forwardedProps": props,
        },
        timeout=120,
    )
    assert response.status_code == 200
    events = run_events(response.text)
    if finished:
        assert events[-1]["type"] == "RUN_FINISHED", events
    return events


@pytest.fixture
def gate():
    """No pass runs out, unless a test says which (`PassGate`)."""
    return PassGate(expired=())


@pytest.fixture
def overloaded():
    """How many of the first Messages calls the stand-in answers as Anthropic does at capacity."""
    return 0


@pytest.fixture
def sent_headers():
    """Each request's path and headers, as the stand-in for the gateway received them."""
    return []


@pytest.fixture
def harness(monkeypatch, tmp_path, gate, overloaded, sent_headers):
    keys: list[str] = []
    with fake_provider(keys, gate, headers=sent_headers, overloaded=overloaded) as (base, bodies):
        for name, value in gateway_environment("anthropic")(base).items():
            monkeypatch.setenv(name, value)
        monkeypatch.delenv("CLAUDE_CODE_OAUTH_TOKEN", raising=False)
        monkeypatch.setenv("HOME", str(tmp_path))
        monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / ".claude"))
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        listener = _listener()
        port = listener.getsockname()[1]
        monkeypatch.setenv("PORT", str(port))
        from src import main

        server, thread = _serve(importlib.reload(main).app, listener)
        try:
            yield port, keys, bodies
        finally:
            server.should_exit = True
            thread.join(timeout=10)
            listener.close()


class _Lines(logging.Handler):
    def __init__(self):
        super().__init__()
        self.lines = []

    def emit(self, record):
        self.lines.append(record.getMessage())


def test_the_way_back_in_keeps_its_secret_out_of_the_log_and_the_gateway(harness):
    """The secret that lets a query's model calls back in is in no log line and never leaves.

    FOUND IN THE WASTE AUDIT. It was the last part of the path Claude Code was pointed at
    (`/_run-model/<secret>/v1/messages`), and uvicorn, as the image runs it, writes the path of
    every request to its access log: every model call of every query put the secret in the logs.
    It now travels in a header of its own, which the harness reads and does not pass on.
    """
    from src import run_model_proxy

    port, keys, bodies = harness
    access = _Lines()
    logging.getLogger("uvicorn.access").addHandler(access)
    sent_on = []

    async def record(request):
        sent_on.append(dict(request.headers))

    run_model_proxy._client = httpx.AsyncClient(
        timeout=httpx.Timeout(None, connect=30.0), event_hooks={"request": [record]}
    )
    try:
        _run(port, "thread-quiet", RUN_KEY)
    finally:
        logging.getLogger("uvicorn.access").removeHandler(access)
        run_model_proxy._client = None
    secret = run_model_proxy._by_thread["thread-quiet"].secret
    assert any("/_run-model/" in line for line in access.lines), (
        "the query's model calls came back through the harness",
        access.lines,
    )
    assert not [line for line in access.lines if secret in line], access.lines
    # Passed on with the run's token, and without the secret.
    assert sent_on and set(_messages_keys(keys, 0)) == {RUN_KEY}
    assert not [headers for headers in sent_on if secret in json.dumps(headers)]
    assert secret not in json.dumps(bodies)


def test_a_model_call_coming_back_in_is_not_read_for_a_run(harness):
    """Claude Code's model calls, often megabytes each, are not read, parsed and rewritten for a run.

    `RunModelKey` reads a POST's body whole and parses it to take the server's props out of a run.
    The model calls a query sends back through this harness are POSTs too, carrying the whole
    conversation every step, so each one was buffered and parsed for props it never has. The
    harness's own handler reads only what it passes on: a call that names no query of this
    process is turned away before its body is read at all.
    """
    import asyncio
    import sys as system

    app = system.modules["src.main"].app
    chunk = json.dumps({"role": "user", "content": "x" * 1_000_000}).encode()
    chunks = [b'{"model":"claude-sonnet-5-5","messages":[', *([chunk + b","] * 39), chunk, b"]}"]
    read = []
    sent = []

    async def receive():
        read.append(1)
        index = len(read) - 1
        return {
            "type": "http.request",
            "body": chunks[index] if index < len(chunks) else b"",
            "more_body": index < len(chunks) - 1,
        }

    async def send(message):
        sent.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/_run-model/v1/messages",
        "raw_path": b"/_run-model/v1/messages",
        "query_string": b"",
        "root_path": "",
        "headers": [(b"content-type", b"application/json"), (b"x-openbot-run-model", b"made-up")],
        "client": ("127.0.0.1", 50000),
        "server": ("127.0.0.1", harness[0]),
    }
    asyncio.run(app(scope, receive, send))
    assert sent[0]["status"] == 404
    assert read == [], f"a 40 MB model call was read ({len(read)} chunks) before it was turned away"


def _messages_keys(keys, start):
    """The keys the Messages API calls presented since `start` (Claude Code also asks other routes)."""
    return [key for key in keys[start:] if key]


def test_claude_code_calls_the_gateway_with_the_runs_own_key(harness):
    port, keys, bodies = harness

    _run(port, "thread-org-b", RUN_KEY)
    with_token = _messages_keys(keys, 0)
    assert with_token and set(with_token) == {RUN_KEY}, keys

    # The next run of the thread brings a newer token; the thread's calls carry that from now.
    start = len(keys)
    _run(port, "thread-org-b", LATER_KEY)
    later = _messages_keys(keys, start)
    assert later and set(later) == {LATER_KEY}, keys

    # A run with no token: the environment's key, straight to the gateway, as before.
    start = len(keys)
    _run(port, "thread-without-token")
    without = _messages_keys(keys, start)
    assert without and set(without) == {DEPLOYMENT_KEY}, keys

    # Neither the token nor the organization is ever said to the model.
    text = json.dumps(bodies)
    assert RUN_KEY not in text and LATER_KEY not in text and "contract-organization" not in text


def test_the_way_back_in_takes_nothing_it_does_not_know(harness):
    port, keys, _ = harness
    # No secret this process handed out, so nothing is passed on and no key is spent.
    response = httpx.post(
        f"http://127.0.0.1:{port}/_run-model/made-up-secret/v1/messages",
        json={"model": "claude-sonnet-5-5", "messages": []},
        timeout=30,
    )
    assert response.status_code == 404
    assert keys == []


def _messages_headers(sent_headers):
    return [headers for path, headers in sent_headers if path.endswith("/v1/messages")]


BUSY = 3


@pytest.mark.parametrize("overloaded", [BUSY])
def test_claude_code_retries_its_own_calls_and_the_person_sees_the_wait(harness, sent_headers):
    """Claude Code asks a failing call again itself, the gateway is told so, and the wait is shown.

    FOUND IN THE HARNESS AUDIT (Dec 2026). Claude Code retries a failed model call up to ten times
    (`CLAUDE_CODE_MAX_RETRIES`, code.claude.com/docs/en/errors), and the gateway asked each of
    those again by OpenBot's own policy, ten more: a provider down for good was asked about a
    hundred times for one call. Now every call says Claude Code retries it (`x-openbot-retries:
    own`), so the gateway passes the provider's answer straight back, and Claude Code's own
    `api_retry` reaches the person's app as every engine's wait does (`openbot.reconnecting`, then
    `openbot.reconnected` once the answer starts).

    The real Claude Code this harness ships, against a stand-in for the gateway that answers the
    first calls as Anthropic answers a model at capacity (529, `overloaded_error`).
    """
    port, _, _ = harness
    events = _run(port, "thread-busy", RUN_KEY, send_once=False)

    calls = _messages_headers(sent_headers)
    # Each 529, and the ask that got through: Claude Code's retries, every one said to be its own.
    assert len(calls) == BUSY + 1, [headers.get("x-openbot-retries") for headers in calls]
    assert all(headers.get("x-openbot-retries") == "own" for headers in calls), calls
    custom = [event for event in events if event["type"] == "CUSTOM"]
    names = [event["name"] for event in custom]
    assert "system:api_retry" not in names, names
    waits = [event["value"] for event in custom if event["name"] == "openbot.reconnecting"]
    assert waits, names
    assert [wait["attempt"] for wait in waits] == list(range(1, len(waits) + 1)), waits
    assert all(wait["attempts"] >= 1 and wait["retryInMs"] >= 0 for wait in waits), waits
    assert names.index("openbot.reconnected") > len(names) - 1 - names[::-1].index(
        "openbot.reconnecting"
    ), names
    assert any(event.get("delta") == "ok" for event in events), events


def test_a_query_that_sends_each_call_once_leaves_the_retries_to_the_gateway(harness, sent_headers):
    """A run that asks for one send per call does not say it retries: the gateway does instead."""
    port, _, _ = harness
    _run(port, "thread-once", RUN_KEY)
    calls = _messages_headers(sent_headers)
    assert calls and not [headers for headers in calls if "x-openbot-retries" in headers], calls


@pytest.mark.parametrize("gate", [PassGate(engine=TOKEN)])
def test_a_query_whose_pass_runs_out_renews_it_once_and_keeps_it(harness, gate):
    """A query that outlasts its pass renews it once, and the thread's calls carry the fresh one.

    Found on staging: an unattended job ran past its ten-minute pass, its next model call got the
    gateway's 401, and the run ended. The gateway now says a pass ran out (`x-openbot-pass:
    expired`), and the harness renews it with the run's refresh credential and sends the call again.
    """
    from src import run_model_proxy

    port, keys, bodies = harness
    _run(port, "thread-renewed", RUN_KEY, refresh=REFRESH_KEY)
    used = _messages_keys(keys, 0)
    assert used and used[0] == RUN_KEY, keys
    first_fresh = used.index(FRESH_KEY)
    # Calls that ran out together waited on one renewal; every call after it carries the fresh pass.
    assert set(used[:first_fresh]) == {RUN_KEY} and set(used[first_fresh:]) == {FRESH_KEY}, used
    assert gate.passes == [REFRESH_KEY]
    # The renewal carried the engine's own secret (`MANAGED_AGENT_TOKEN`); no model call did.
    assert gate.engines == [TOKEN] and gate.leaked == [], (gate.engines, gate.leaked)
    assert run_model_proxy._by_thread["thread-renewed"].key == FRESH_KEY
    text = json.dumps(bodies)
    assert REFRESH_KEY not in text and FRESH_KEY not in text


@pytest.mark.parametrize(
    "gate",
    [
        PassGate(engine=TOKEN, refuse_pass=True),
        PassGate(engine=TOKEN, flagged=False),
        # The gateway refuses a renewal that does not carry this engine's own secret.
        PassGate(engine="another-engines-token"),
    ],
)
def test_a_pass_the_gateway_will_not_renew_reaches_claude_code_as_the_gateway_said(harness, gate):
    """A renewal refused, or a 401 that is not a pass running out: Claude Code gets the 401 as it came."""
    port, keys, _ = harness
    events = _run(port, "thread-refused", RUN_KEY, refresh=REFRESH_KEY, finished=False)
    used = _messages_keys(keys, 0)
    assert used and set(used) == {RUN_KEY}, keys
    assert set(gate.passes) <= {REFRESH_KEY}
    assert bool(gate.passes) == gate.flagged
    # The model never answered: the call was not sent again on a pass it does not hold.
    assert not any(event.get("delta") == "ok" for event in events), events

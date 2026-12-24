"""A run's pass to the model gateway that runs out part way is renewed once, and the call sent again.

The server gives each run a pass of about ten minutes (`openbotModelRoute.token`), and with it a
refresh credential (`refresh`). Found on staging: an unattended job ran past its pass, its next model
call got the gateway's 401, and the run ended. Every Python harness sends its model calls through the
`httpx` hook in `shared/run_model_key.py`, which now renews a pass the gateway refused as run out
(`x-openbot-pass: expired`) and sends the call again once (RFC 6750 §3.1; google-auth and Claude Code
do the same on a 401).

Driven as a harness drives it: a run's body through `RunModelKey`, then the real Anthropic SDK's
clients, sync and async, against a stand-in for the gateway on loopback.
"""

import asyncio
import contextvars
import logging
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import anthropic
import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from harness_contract import (
    DEPLOYMENT_KEY,
    EXPIRED_BODIES,
    FRESH_KEY,
    REFRESH_KEY,
    RUN_KEY,
    PassGate,
    fake_provider,
)
from run_model_key import RunModelKey

MODEL = "claude-sonnet-5-5"


def _ask(client):
    return client.messages.create(
        model=MODEL, max_tokens=8, messages=[{"role": "user", "content": "Hello?"}]
    )


def _outcome(call):
    try:
        reply = call()
        return {"text": reply.content[0].text}
    except anthropic.APIStatusError as error:
        return {
            "status": error.status_code,
            "pass": error.response.headers.get("x-openbot-pass"),
            "body": error.body,
        }


def _harness(base: str, mode: str, calls: int) -> FastAPI:
    """A harness's app in small: `calls` model calls a run, one after another or `together`."""
    gateway = f"{base}/api/model-provider/anthropic"
    app = FastAPI()

    @app.post("/")
    async def run(request: Request):
        await request.body()
        if mode == "async":
            client = anthropic.AsyncAnthropic(base_url=gateway, api_key=DEPLOYMENT_KEY, max_retries=0)

            async def one():
                try:
                    reply = await _ask(client)
                    return {"text": reply.content[0].text}
                except anthropic.APIStatusError as error:
                    return {
                        "status": error.status_code,
                        "pass": error.response.headers.get("x-openbot-pass"),
                        "body": error.body,
                    }

            if calls < 0:
                return await asyncio.gather(*(one() for _ in range(-calls)))
            return [await one() for _ in range(calls)]
        client = anthropic.Anthropic(base_url=gateway, api_key=DEPLOYMENT_KEY, max_retries=0)
        if calls < 0:
            # Threads the run hands its work to, each with the run's context, as frameworks do.
            with ThreadPoolExecutor(-calls) as pool:
                futures = [
                    pool.submit(contextvars.copy_context().run, _outcome, lambda: _ask(client))
                    for _ in range(-calls)
                ]
                return [future.result() for future in futures]
        return await asyncio.to_thread(lambda: [_outcome(lambda: _ask(client)) for _ in range(calls)])

    return RunModelKey(app)


def _run(gate: PassGate, mode: str, calls: int, *, refresh: str | None = REFRESH_KEY):
    keys: list[str] = []
    route = {"via": "anthropic", "token": RUN_KEY, **({"refresh": refresh} if refresh else {})}
    with fake_provider(keys, gate) as (base, bodies):
        response = TestClient(_harness(base, mode, calls)).post(
            "/", json={"forwardedProps": {"openbotModelRoute": route}}
        )
    assert response.status_code == 200, response.text
    return response.json(), keys, bodies


OK = {"text": "ok"}
REFUSED = {"status": 401, "pass": "expired", "body": EXPIRED_BODIES["anthropic"]}
# The engine's own secret, which the gateway requires on a renewal (`PassGate`'s default).
ENGINE = "contract-token"


@pytest.fixture(autouse=True)
def engine_token(monkeypatch):
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", f"  {ENGINE}  ")


@pytest.mark.parametrize("mode", ["async", "sync"])
def test_a_pass_that_ran_out_is_renewed_once_and_kept_for_the_run(mode):
    gate = PassGate()
    outcomes, keys, _ = _run(gate, mode, 2)
    assert outcomes == [OK, OK]
    assert gate.passes == [REFRESH_KEY]
    # The renewal carried the engine's own secret, trimmed; no model call did.
    assert gate.engines == [ENGINE] and gate.leaked == []
    # Refused, sent again on the fresh pass, and the run's next call on the fresh pass from the start.
    assert keys == [RUN_KEY, FRESH_KEY, FRESH_KEY]


@pytest.mark.parametrize("mode", ["async", "sync"])
@pytest.mark.parametrize("configured", [None, "   "])
def test_an_engine_without_its_own_secret_does_not_renew(mode, configured, monkeypatch):
    """A refresh credential alone renews nothing (RFC 6749 §6): the 401, and no renewal asked."""
    if configured is None:
        monkeypatch.delenv("MANAGED_AGENT_TOKEN")
    else:
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", configured)
    gate = PassGate()
    outcomes, keys, _ = _run(gate, mode, 1)
    assert outcomes == [REFUSED]
    assert gate.passes == []
    assert keys == [RUN_KEY]


@pytest.mark.parametrize("mode", ["async", "sync"])
def test_calls_that_run_out_together_wait_on_one_renewal(mode):
    gate = PassGate(renew_delay=0.3)
    outcomes, keys, _ = _run(gate, mode, -2)
    assert outcomes == [OK, OK]
    assert gate.passes == [REFRESH_KEY], "one renewal for the run, not one a call"
    assert sorted(keys) == sorted([RUN_KEY, RUN_KEY, FRESH_KEY, FRESH_KEY])


@pytest.mark.parametrize("mode", ["async", "sync"])
def test_a_401_that_is_not_a_pass_running_out_is_handed_back_as_it_is(mode):
    # A provider's own refusal of its key passes through the gateway as a 401 without the header.
    gate = PassGate(flagged=False)
    outcomes, keys, _ = _run(gate, mode, 1)
    assert outcomes == [{**REFUSED, "pass": None}]
    assert gate.passes == []
    assert keys == [RUN_KEY]


@pytest.mark.parametrize("mode", ["async", "sync"])
def test_a_renewal_the_gateway_refuses_hands_back_the_original_401(mode, caplog):
    gate = PassGate(refuse_pass=True)
    with caplog.at_level(logging.DEBUG):
        outcomes, keys, _ = _run(gate, mode, 1)
    assert outcomes == [REFUSED]
    assert gate.passes == [REFRESH_KEY]
    assert keys == [RUN_KEY]
    # Said in the log, without a credential.
    assert "did not renew" in caplog.text
    for secret in (RUN_KEY, REFRESH_KEY, FRESH_KEY, ENGINE):
        assert secret not in caplog.text


@pytest.mark.parametrize("mode", ["async", "sync"])
def test_a_run_with_no_refresh_credential_is_as_before(mode):
    gate = PassGate()
    outcomes, keys, _ = _run(gate, mode, 1, refresh=None)
    assert outcomes == [REFUSED]
    assert gate.passes == []
    assert keys == [RUN_KEY]


@pytest.mark.parametrize("mode", ["async", "sync"])
def test_a_fresh_pass_refused_as_run_out_too_is_not_renewed_again(mode):
    gate = PassGate(expired=(RUN_KEY, FRESH_KEY))
    outcomes, keys, _ = _run(gate, mode, 1)
    assert outcomes == [REFUSED]
    assert gate.passes == [REFRESH_KEY]
    assert keys == [RUN_KEY, FRESH_KEY]


def test_a_renewal_that_cannot_reach_the_gateway_hands_back_the_original_401():
    """A network error on the renewal is no renewal: the 401 the call got, as it came."""
    import httpx
    from run_model_key import RunPass, send_on_pass

    def send(request):
        return httpx.Response(
            401, headers={"x-openbot-pass": "expired"}, json=EXPIRED_BODIES["openai"], request=request
        )

    asked = []

    def ask(renewal):
        asked.append(dict(renewal.headers))
        raise httpx.ConnectError("gateway unreachable")

    request = httpx.Request(
        "POST", "http://openbot:4000/api/model-provider/v1/chat/completions", content=b"{}"
    )
    holder = RunPass(RUN_KEY, REFRESH_KEY, ENGINE)
    response = send_on_pass(holder, request, send, ask)
    assert response.status_code == 401 and response.json() == EXPIRED_BODIES["openai"]
    assert holder.token == RUN_KEY
    assert [(h["authorization"], h["x-openbot-agent-token"]) for h in asked] == [
        (f"Bearer {REFRESH_KEY}", ENGINE)
    ]
    for secret in (RUN_KEY, REFRESH_KEY, ENGINE):
        assert secret not in repr(holder)


def test_the_renewal_goes_to_the_gateway_root():
    import httpx
    from run_model_key import _pass_url

    for base, expected in [
        ("http://openbot:4000/api/model-provider/v1/chat/completions", "http://openbot:4000/api/model-provider/pass"),
        ("http://openbot:4000/api/model-provider/anthropic/v1/messages?beta=true", "http://openbot:4000/api/model-provider/pass"),
        ("https://bot.example.test/proxy/api/model-provider/v1/responses", "https://bot.example.test/proxy/api/model-provider/pass"),
    ]:
        assert _pass_url(httpx.URL(base)) == expected

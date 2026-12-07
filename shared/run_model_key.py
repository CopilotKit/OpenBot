"""A run's own key to OpenBot's model gateway, for every Python harness OpenBot runs.

One harness serves every organization of an OpenBot. Its model calls go to the server's model
gateway (`/api/model-provider/...`), which answers each on the AI connection of the organization
the caller's key names. The key in the harness's environment is the deployment's gateway token,
and it names one organization. So the server sends each run a token of its own, minted for that
run in its organization, as `forwardedProps.openbotModelRoute: {"via": ..., "token": ...}`, and the
harness calls the model with it for that run.

THE FRAMEWORKS BUILD THEIR MODEL CLIENTS ONCE, at start, from the environment, and each has its own
way of doing it. So the key is swapped where every one of them ends up: the HTTP request. A harness
wraps its app in `RunModelKey`, which reads the token from the run's body (and takes the server's
props out of it, so no framework ever holds the token in its state), and keeps it for the run in
a context variable; every request the harness then sends through `httpx` (the OpenAI and Anthropic
SDKs, LiteLLM and the rest) carries it in place of the environment's key.

ONLY TO THE GATEWAY. The token replaces a key only on a request whose path is the gateway's
(`/api/model-provider/`). A harness given a provider key of its own sends that key to the provider
as before, and a run that brought no token sends what it always sent.

A PASS THAT RUNS OUT IS RENEWED, AND THE CALL ASKED AGAIN ONCE. The token is a pass of about ten
minutes. Found on staging: an unattended job ran past it, and its next model call got the gateway's
401, which ended the run. The server mints a fresh pass on every step it carries a run through, but
inside one step a harness's own tool loop can outlast it. So the route may also carry a refresh
credential (`"refresh": "obgr_..."`), and a call the gateway refuses because its pass ran out (a 401
with `x-openbot-pass: expired`, never any other 401: a provider's own refusal of its key passes
through as a 401 without it) gets a fresh pass from the gateway (`POST <gateway>/pass` with the
refresh credential as its bearer) and is sent again once with it. That pass is the run's from then
on, for every task and thread of the run, and calls that run out together wait for one renewal.
A renewal that fails, and a second refusal after one, hand the caller the gateway's 401 as it came.
This is OAuth's own way with an expired token (RFC 6750 §3.1,
https://www.rfc-editor.org/rfc/rfc6750.html), and what google-auth does on a 401
(https://raw.githubusercontent.com/googleapis/google-auth-library-python/main/google/auth/transport/requests.py)
and Claude Code with its OAuth token (https://code.claude.com/docs/en/authentication,
https://github.com/anthropics/claude-code/issues/54443): refresh, then retry the call once.

THE ENGINE AUTHENTICATES ITS RENEWAL. A confidential client authenticates when it refreshes a
token (RFC 6749 §6 and §10.4, https://www.rfc-editor.org/rfc/rfc6749.html; RFC 9700 §4.14,
https://www.rfc-editor.org/rfc/rfc9700.html), so a refresh credential that leaked is no use alone.
This engine's own secret is `MANAGED_AGENT_TOKEN`, the token it checks on the server's runs: the
renewal, and only the renewal, carries it as `x-openbot-agent-token`. An engine without one does
not renew, and its caller gets the gateway's 401.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import threading
from concurrent.futures import Future
from contextvars import ContextVar
from typing import Any, Awaitable, Callable

GATEWAY_PATH = "/api/model-provider/"
# The header the gateway's 401 carries when the pass it refused ran out, and its value.
PASS_HEADER = "x-openbot-pass"
PASS_EXPIRED = "expired"
# How long a renewal may take, and how long a call waits on another's.
PASS_TIMEOUT = {"connect": 10.0, "read": 20.0, "write": 10.0, "pool": 10.0}
PASS_WAIT_SECONDS = 30.0
# The engine's own secret, which authenticates a renewal, and the header it goes in.
ENGINE_TOKEN = "MANAGED_AGENT_TOKEN"
ENGINE_HEADER = "x-openbot-agent-token"

_log = logging.getLogger("openbot.run_model_key")

# The props only the server writes and only this module reads, taken out of every run.
SERVER_PROPS = (
    "openbotModelRoute",
    "openbotOrganization",
    "openbot_model_route",
    "openbot_organization",
)


class RunPass:
    """A run's pass to the gateway, and the credential that renews it.

    One object for the whole run, kept in the context variable: every task the run starts, and
    every thread it hands work to, holds this same one, so a pass one of them renewed is the pass
    all of them send next. `engine` is the engine's own secret, which authenticates a renewal: none,
    no renewal. Never shows a credential in a repr or a log.
    """

    __slots__ = ("token", "refresh", "engine", "_mutex", "_renewing")

    def __init__(self, token: str, refresh: str = "", engine: str = ""):
        self.token = token
        self.refresh = refresh
        self.engine = engine
        self._mutex = threading.Lock()
        self._renewing: Future | None = None

    def __repr__(self) -> str:
        return f"RunPass(renewable={self.renewable})"

    @property
    def renewable(self) -> bool:
        return bool(self.refresh and self.engine)

    def _claim(self, failed: str) -> tuple[str | None, Future | None, bool]:
        """After `failed` ran out: the pass to send again with now, or the renewal to wait on.

        Answers `(pass, None, False)` when another call already renewed it, `(None, renewal,
        True)` to the call that is to renew it, `(None, renewal, False)` to one that waits on
        that, and `(None, None, False)` when there is nothing to renew it with.
        """
        with self._mutex:
            if self.token != failed:
                return self.token, None, False
            if not self.renewable:
                return None, None, False
            if self._renewing is not None:
                return None, self._renewing, False
            self._renewing = Future()
            return None, self._renewing, True

    def _settle(self, fresh: str | None) -> None:
        with self._mutex:
            if fresh:
                self.token = fresh
            renewing, self._renewing = self._renewing, None
        if renewing is not None:
            renewing.set_result(fresh)


_run_key: ContextVar[RunPass | None] = ContextVar("openbot_run_model_key", default=None)


def run_pass() -> RunPass | None:
    """The pass of the run in progress, with its refresh credential, or None."""
    return _run_key.get()


def run_key() -> str | None:
    """The token of the run in progress, or None."""
    holder = _run_key.get()
    return holder.token if holder is not None else None


def _route(props: Any) -> dict:
    if not isinstance(props, dict):
        return {}
    route = props.get("openbotModelRoute")
    if not isinstance(route, dict) or route.get("via") not in ("openai", "anthropic"):
        return {}
    return route


def key_from(props: Any) -> str:
    """The token the server sent in a run's forwarded props, or an empty string."""
    token = _route(props).get("token")
    return token.strip() if isinstance(token, str) else ""


def engine_token() -> str:
    """This engine's own secret (`MANAGED_AGENT_TOKEN`), which authenticates a renewal, or ""."""
    return (os.environ.get(ENGINE_TOKEN) or "").strip()


def refresh_from(props: Any) -> str:
    """The credential that renews the run's token, when the server sent one, or an empty string."""
    refresh = _route(props).get("refresh")
    return refresh.strip() if isinstance(refresh, str) else ""


def _put(headers: Any, key: str) -> None:
    """`key` in place of the key a request carries.

    OpenAI's SDK sends its key as `Authorization: Bearer`, Anthropic's as `x-api-key`. Each is
    replaced where it is; a request with neither is given the bearer the gateway reads first.
    """
    had_api_key = "x-api-key" in headers
    if had_api_key:
        headers["x-api-key"] = key
    if "authorization" in headers or not had_api_key:
        headers["authorization"] = f"Bearer {key}"


def with_run_key(headers: Any, path: str) -> None:
    """The run's token in place of the key on a request to the gateway; nothing otherwise."""
    key = run_key()
    if key and GATEWAY_PATH in path:
        _put(headers, key)


def _ran_out(response) -> bool:
    """The gateway refused the pass because it ran out, and only that."""
    return (
        response.status_code == 401
        and (response.headers.get(PASS_HEADER) or "").strip().lower() == PASS_EXPIRED
    )


def _pass_url(url) -> str | None:
    """`POST <gateway root>/pass`, the root being the address up to `/api/model-provider`."""
    path = url.path
    at = path.find(GATEWAY_PATH)
    if at < 0:
        return None
    root = path[: at + len(GATEWAY_PATH) - 1]
    return f"{url.scheme}://{url.netloc.decode('ascii')}{root}/pass"


def _pass_request(request, holder: RunPass):
    """The renewal: the refresh credential as its bearer, and the engine's own secret beside it."""
    url = _pass_url(request.url)
    if url is None:
        return None
    return type(request)(
        "POST",
        url,
        headers={"authorization": f"Bearer {holder.refresh}", ENGINE_HEADER: holder.engine},
        extensions={"timeout": PASS_TIMEOUT},
    )


def _fresh_from(status: int, body: bytes) -> str | None:
    if status != 200:
        _log.warning("The model gateway did not renew this run's pass (HTTP %s).", status)
        return None
    try:
        token = json.loads(body).get("token")
    except (ValueError, AttributeError):
        token = None
    if not isinstance(token, str) or not token.strip():
        _log.warning("The model gateway renewed this run's pass with no token in its answer.")
        return None
    return token.strip()


def _replayable(request) -> bool:
    """Whether the request's body is held whole, so it can be sent again as it was."""
    try:
        request.content
    except Exception:  # httpx's RequestNotRead: a streamed body, gone once sent.
        return False
    return True


def send_on_pass(holder: RunPass | None, request, send: Callable, ask: Callable):
    """`send(request)` on the run's pass, renewed once and the call sent again if it ran out.

    `ask(request)` sends the renewal (`POST <gateway>/pass`); both send unchanged, without this
    module's swap. A request that is not the gateway's, or a run with no pass, is sent as it is.
    """
    if holder is None or GATEWAY_PATH not in request.url.path:
        return send(request)
    sent = holder.token
    _put(request.headers, sent)
    response = send(request)
    if not _ran_out(response) or not _replayable(request):
        return response
    fresh, renewing, mine = holder._claim(sent)
    if mine:
        try:
            fresh = _renew(request, holder, ask)
        finally:
            holder._settle(fresh)
    elif renewing is not None:
        try:
            fresh = renewing.result(timeout=PASS_WAIT_SECONDS)
        except Exception:
            fresh = None
    if not fresh:
        return response
    response.close()
    _put(request.headers, fresh)
    return send(request)


async def asend_on_pass(
    holder: RunPass | None,
    request,
    send: Callable[[Any], Awaitable[Any]],
    ask: Callable[[Any], Awaitable[Any]],
):
    """`send_on_pass` for an async client."""
    if holder is None or GATEWAY_PATH not in request.url.path:
        return await send(request)
    sent = holder.token
    _put(request.headers, sent)
    response = await send(request)
    if not _ran_out(response) or not _replayable(request):
        return response
    fresh, renewing, mine = holder._claim(sent)
    if mine:
        try:
            fresh = await _arenew(request, holder, ask)
        finally:
            holder._settle(fresh)
    elif renewing is not None:
        try:
            fresh = await asyncio.wait_for(asyncio.wrap_future(renewing), PASS_WAIT_SECONDS)
        except Exception:
            fresh = None
    if not fresh:
        return response
    await response.aclose()
    _put(request.headers, fresh)
    return await send(request)


def _renew(request, holder: RunPass, ask: Callable) -> str | None:
    renewal = _pass_request(request, holder)
    if renewal is None:
        return None
    try:
        answer = ask(renewal)
        try:
            return _fresh_from(answer.status_code, answer.read())
        finally:
            answer.close()
    except Exception as error:  # A network error is no renewal: the caller gets the 401.
        _unreached(error)
        return None


def _unreached(error: Exception) -> None:
    """Said in the log by the error's kind alone: its message may hold the address and more."""
    _log.warning(
        "The model gateway could not be asked to renew this run's pass (%s).",
        type(error).__name__,
    )


async def _arenew(request, holder: RunPass, ask: Callable) -> str | None:
    renewal = _pass_request(request, holder)
    if renewal is None:
        return None
    try:
        answer = await ask(renewal)
        try:
            return _fresh_from(answer.status_code, await answer.aread())
        finally:
            await answer.aclose()
    except Exception as error:  # A network error is no renewal: the caller gets the 401.
        _unreached(error)
        return None


_installed = False


def install() -> None:
    """Every HTTP request of this process carries the run's token to the gateway. Idempotent.

    `httpx` and `httpx2`, the fork the OpenAI and Anthropic SDKs moved to; a framework that uses
    either sends through `Client.send` or `AsyncClient.send`, whatever it builds on top.
    """
    global _installed
    if _installed:
        return
    import importlib

    for name in ("httpx", "httpx2"):
        try:
            module = importlib.import_module(name)
        except ImportError:
            continue
        _patch(module.Client, module.AsyncClient)
    _installed = True


def _patch(client, async_client) -> None:
    sync_send = client.send
    async_send = async_client.send

    def send(self, request, *args, **kwargs):
        return send_on_pass(
            _run_key.get(),
            request,
            lambda again: sync_send(self, again, *args, **kwargs),
            lambda renewal: sync_send(self, renewal),
        )

    async def asend(self, request, *args, **kwargs):
        return await asend_on_pass(
            _run_key.get(),
            request,
            lambda again: async_send(self, again, *args, **kwargs),
            lambda renewal: async_send(self, renewal),
        )

    client.send = send
    async_client.send = asend


class RunModelKey:
    """ASGI middleware: the run's token kept for the run, and the server's props taken out.

    Reads a POST's JSON body whole, takes `SERVER_PROPS` out of its `forwardedProps`, and hands the
    app the body without them. The token is kept in a context variable for as long as the app
    answers, which every task the app starts inherits.

    `skip_paths` are path prefixes whose requests are no run and are passed on untouched, their
    body unread: a harness that takes its framework's own model calls back in (agent-claude-sdk's
    `/_run-model/`) gets the whole conversation in each, megabytes a step, with nothing in it for
    this to take out.
    """

    def __init__(self, app, skip_paths: tuple[str, ...] = ()):
        self.app = app
        self.skip_paths = tuple(skip_paths)
        install()

    async def __call__(self, scope, receive, send):
        if (
            scope.get("type") != "http"
            or scope.get("method") != "POST"
            or (self.skip_paths and str(scope.get("path", "")).startswith(self.skip_paths))
        ):
            await self.app(scope, receive, send)
            return
        chunks = []
        while True:
            message = await receive()
            if message["type"] != "http.request":
                # The client went away before the body was whole: nothing to run.
                await self.app(scope, _replay(b"", receive), send)
                return
            chunks.append(message.get("body", b""))
            if not message.get("more_body", False):
                break
        body = b"".join(chunks)
        token = refresh = ""
        try:
            parsed = json.loads(body) if body else None
        except ValueError:
            parsed = None
        if isinstance(parsed, dict):
            props = parsed.get("forwardedProps")
            if not isinstance(props, dict):
                props = parsed.get("forwarded_props")
            if isinstance(props, dict):
                token = key_from(props)
                refresh = refresh_from(props)
                if any(name in props for name in SERVER_PROPS):
                    for name in SERVER_PROPS:
                        props.pop(name, None)
                    body = json.dumps(parsed).encode("utf-8")
                    scope = {
                        **scope,
                        "headers": [
                            (name, value)
                            for name, value in scope.get("headers", [])
                            if name.lower() != b"content-length"
                        ]
                        + [(b"content-length", str(len(body)).encode("ascii"))],
                    }
        holder = RunPass(token, refresh, engine_token()) if token else None
        reset = _run_key.set(holder)
        try:
            await self.app(scope, _replay(body, receive), send)
        finally:
            _run_key.reset(reset)


def _replay(body: bytes, receive):
    """`receive`, answering the body once and then whatever the client sends next."""
    sent = False

    async def replay():
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": body, "more_body": False}
        return await receive()

    return replay

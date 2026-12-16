"""Claude Code's model calls on a run's own gateway token, in its organization.

One harness serves every organization of an OpenBot. Its model calls go to the server's model
gateway, which answers each on the AI connection of the organization the caller's key names, and
the key in this container's environment names one organization. So the server sends each run a
token of its own (`openbotModelRoute`), which `RunModelKey` keeps for the run
(`shared/run_model_key.py`).

The Python harnesses send their model calls themselves, and that module puts the token on each.
Here Claude Code sends them, from a process of its own that lives across runs: a query waits on a
tool's result while the person decides, and the next run carries it on. A key fixed in its
environment would be the first run's, past its ten minutes. So a query on the gateway is pointed at
this harness instead (`/_run-model/`), with a secret only it knows in a header of its own
(`SECRET_HEADER`), and every call it makes is passed on to the gateway with the newest token any run
of that thread brought.

The secret is in a header, not the path: uvicorn writes every request's path to its access log, and
with the secret in it every model call of every query wrote the secret to the logs.

Only where the configured address is the gateway's (`/api/model-provider/`) and a run brought a
token. Otherwise Claude Code is given what it always was.

A query outlasts its pass too: one long query runs past the pass's ten minutes before any run steps
in. So the thread's slot keeps the run's pass whole, refresh credential and all (`RunPass`), and a
call the gateway refuses because the pass ran out (`x-openbot-pass: expired`) is renewed and sent
again once, as every Python harness's calls are (`send_on_pass` in shared/run_model_key.py, which
cites the OAuth practice it follows). The renewed pass is the slot's from then on.
"""

import os
import secrets
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit

# The module every Python harness shares: beside this harness in the repository, at /shared in the
# image the Dockerfile builds.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from run_model_key import GATEWAY_PATH, RunPass, asend_on_pass, run_pass  # noqa: E402

PROXY_PATH = "/_run-model/"
# The header a query's model calls carry their secret in, set through Claude Code's
# `ANTHROPIC_CUSTOM_HEADERS` (code.claude.com/docs/en/env-vars: "Name: Value", one a line).
SECRET_HEADER = "x-openbot-run-model"
CUSTOM_HEADERS = "ANTHROPIC_CUSTOM_HEADERS"
# CLAUDE CODE RETRIES ITS OWN MODEL CALLS, so the gateway passes the provider's answer straight back
# rather than asking again too. Claude Code asks a failing call again up to ten times, with backoff,
# keeping to `Retry-After` (code.claude.com/docs/en/errors, "Automatic retries"), and the gateway
# asked each of those again by OpenBot's own policy: a provider down for good was asked about a
# hundred times for one call, and the person waited out both backoffs. One owner of retries, the
# caller, as Claude Code's own docs place it in front of a gateway (code.claude.com/docs/en/
# llm-gateway-rollout, "Maintain the gateway"). Its waits reach the person as every engine's do
# (`openbot.reconnecting`, adapter.py).
OWN_RETRIES = "x-openbot-retries: own"

# A thread's slot outlives a run: its query may wait on a person for hours. One a day old is gone.
SLOT_SECONDS = 24 * 60 * 60


class _Slot:
    """A thread's way back in: its secret, and the pass of the newest run that brought one."""

    __slots__ = ("secret", "run_pass", "at")

    def __init__(self, secret: str, run_pass: RunPass):
        self.secret = secret
        self.run_pass = run_pass
        self.at = time.monotonic()

    @property
    def key(self) -> str:
        return self.run_pass.token


_by_thread: dict[str, _Slot] = {}
_by_secret: dict[str, _Slot] = {}


def _gateway_base() -> str:
    base = (os.environ.get("ANTHROPIC_BASE_URL") or "").strip().rstrip("/")
    return base if base and GATEWAY_PATH in urlsplit(base).path + "/" else ""


def _forget_old(now: float) -> None:
    for thread, slot in list(_by_thread.items()):
        if now - slot.at > SLOT_SECONDS:
            del _by_thread[thread]
            _by_secret.pop(slot.secret, None)


def query_environment(thread_id: str | None, owns_retries: bool = True) -> dict[str, str]:
    """What a new query of `thread_id` is started with, so its calls come back through here.

    Empty where the configured address is not the gateway's. Where the run brought no token, only
    the word that Claude Code retries its own calls (`OWN_RETRIES`): its calls go to the gateway as
    they always did. Not that word where the query sends each call once (`owns_retries` False):
    the gateway retries those.
    """
    # Headers the container already sends with its model calls go on being sent, as the SDK lays
    # a query's environment over the container's own.
    custom = (os.environ.get(CUSTOM_HEADERS) or "").strip()
    own = OWN_RETRIES if owns_retries else ""
    if not _gateway_base():
        return {}
    holder = run_pass()
    if holder is None or not holder.token or not thread_id:
        return {CUSTOM_HEADERS: "\n".join(line for line in (custom, own) if line)} if own else {}
    now = time.monotonic()
    _forget_old(now)
    slot = _by_thread.get(thread_id)
    if slot is None:
        slot = _Slot(secrets.token_urlsafe(32), holder)
        _by_thread[thread_id] = slot
        _by_secret[slot.secret] = slot
    slot.run_pass, slot.at = holder, now
    port = (os.environ.get("PORT") or "4212").strip()
    return {
        "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{port}{PROXY_PATH.rstrip('/')}",
        CUSTOM_HEADERS: "\n".join(
            line
            for line in (custom, f"{SECRET_HEADER}: {slot.secret}", own)
            if line
        ),
        # Claude Code needs a key to start; the one it sends is replaced on the way out.
        "ANTHROPIC_API_KEY": "openbot-run-model",
    }


def refresh(thread_id: str | None) -> None:
    """A run of `thread_id` brought a newer token: the query it carries on sends that from now.

    The run's pass itself, so a renewal made for the query is the run's too, and the other way round.
    """
    holder = run_pass()
    slot = _by_thread.get(thread_id or "")
    if holder is not None and holder.token and slot is not None:
        slot.run_pass, slot.at = holder, time.monotonic()


def slot_key(secret: str) -> str | None:
    slot = _by_secret.get(secret)
    return slot.key if slot is not None else None


def _slot_pass(secret: str) -> RunPass | None:
    slot = _by_secret.get(secret)
    return slot.run_pass if slot is not None else None


# What is not passed on to the gateway: how this hop was made, the key Claude Code was given, and
# the secret that let it back in.
_REQUEST_DROPPED = {
    "host",
    "content-length",
    "connection",
    "authorization",
    "x-api-key",
    SECRET_HEADER,
}
# What is not passed back: how the gateway's answer was framed, which this hop frames again.
_RESPONSE_DROPPED = {"content-length", "transfer-encoding", "connection"}

_client = None


async def forward(request, path: str):
    """One of Claude Code's model calls, passed on to the gateway with its thread's newest token.

    Turned away before its body is read when it names no query of this process. A pass the gateway
    refuses as run out is renewed and the call sent again once (`asend_on_pass`).
    """
    import httpx
    from fastapi.responses import JSONResponse, StreamingResponse
    from starlette.background import BackgroundTask

    global _client
    holder = _slot_pass((request.headers.get(SECRET_HEADER) or "").strip())
    base = _gateway_base()
    client_host = request.client.host if request.client else ""
    if holder is None or not holder.token or not base or client_host not in ("127.0.0.1", "::1"):
        return JSONResponse({"error": "not found"}, status_code=404)
    if _client is None:
        _client = httpx.AsyncClient(timeout=httpx.Timeout(None, connect=30.0))
    target = f"{base}/{path}"
    if request.url.query:
        target = f"{target}?{request.url.query}"
    headers = {
        name: value
        for name, value in request.headers.items()
        if name.lower() not in _REQUEST_DROPPED
    }
    # Swapped for the slot's pass as it is sent, and again if that pass is renewed.
    headers["x-api-key"] = ""
    upstream = _client.build_request(
        request.method, target, headers=headers, content=await request.body()
    )
    client = _client
    response = await asend_on_pass(
        holder,
        upstream,
        lambda again: client.send(again, stream=True),
        lambda renewal: client.send(renewal),
    )
    return StreamingResponse(
        response.aiter_raw(),
        status_code=response.status_code,
        headers={
            name: value
            for name, value in response.headers.items()
            if name.lower() not in _RESPONSE_DROPPED
        },
        background=BackgroundTask(response.aclose),
    )

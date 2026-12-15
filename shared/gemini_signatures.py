"""Google's placeholder on a tool call that goes back to Gemini without its thought signature.

Gemini 3 and later give the first function call of each model step a thought signature, and refuse
a request whose current turn (everything after the newest user message with words) holds a step
whose first call comes back without it: 400, "Function call is missing a thought_signature in
functionCall parts" (https://ai.google.dev/gemini-api/docs/thought-signatures). On Google's
OpenAI-compatible endpoint, which a Gemini key saved in Settings or OpenBot Desktop and OpenBot's
model gateway both use, the signature is `tool_calls[i].extra_content.google.thought_signature`.

OpenBot runs a Bot's tool between two runs and sends the call back in the thread with its result.
An engine whose AG-UI integration does not carry the signature on the call (as its
`encryptedValue`) sends the call back unsigned, and Gemini refuses the run that brings the tool's
result. Where an engine can carry the real signature it does (see agent-adk and agent-crewai).
Where it cannot, or the thread has none for a call (a conversation from before, or a call another
provider's model made), Google documents a value for a call whose signature is not available,
`skip_thought_signature_validator`, and this module puts it on that call.

AT THE HTTP REQUEST, as `run_model_key.py` puts a run's key in: each framework builds its model
request its own way (LiteLLM, the OpenAI SDK under AG2 or Langroid), and every one of them sends it
through `httpx`. `install()` wraps `httpx`'s and `httpx2`'s sends, and changes only a request that
is all of these:
- a POST to Chat Completions,
- on Google's own host or OpenBot's model gateway,
- for a Gemini model that checks signatures (Gemini 3 on; Gemini 1 and 2 never asked for them).
In it, the first call of each assistant step that has no signature gets the placeholder, which is
all Gemini checks. A signature already there is kept. Every other request is sent as it was built.
"""

from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import urlsplit

GEMINI_SKIP_SIGNATURE = "skip_thought_signature_validator"

GOOGLE_HOST = "generativelanguage.googleapis.com"
GATEWAY_PATH = "/api/model-provider/"

# A Gemini model by Google's name, after any namespace a gateway puts in front (`google/gemini-…`).
_GEMINI = re.compile(r"^gemini-", re.IGNORECASE)
_BEFORE_SIGNATURES = re.compile(r"^gemini-[12][.-]", re.IGNORECASE)


def checks_signatures(model: Any) -> bool:
    """Whether a model name is a Gemini model that checks thought signatures: Gemini 3 on."""
    if not isinstance(model, str):
        return False
    name = model.strip().rsplit("/", 1)[-1]
    return bool(_GEMINI.match(name)) and not _BEFORE_SIGNATURES.match(name)


def sign_steps(messages: Any) -> bool:
    """Each assistant step's first call given the placeholder where it has no signature.

    Gemini checks only a step's first call, and gives only that one a signature. Whether any call
    was changed.
    """
    changed = False
    for message in messages if isinstance(messages, list) else []:
        if not isinstance(message, dict) or message.get("role") != "assistant":
            continue
        calls = message.get("tool_calls")
        if not isinstance(calls, list) or not calls or not isinstance(calls[0], dict):
            continue
        first = calls[0]
        extra = first.get("extra_content")
        extra = extra if isinstance(extra, dict) else {}
        google = extra.get("google")
        google = google if isinstance(google, dict) else {}
        if google.get("thought_signature"):
            continue
        first["extra_content"] = {
            **extra,
            "google": {**google, "thought_signature": GEMINI_SKIP_SIGNATURE},
        }
        changed = True
    return changed


def signed_body(method: str, url: str, content: bytes | None) -> bytes | None:
    """A Chat Completions body for Gemini with its unsigned steps signed, or None to send it as is."""
    if (method or "").upper() != "POST" or not content:
        return None
    parts = urlsplit(url)
    path = parts.path or ""
    if not path.endswith("/chat/completions"):
        return None
    if (parts.hostname or "").lower() != GOOGLE_HOST and GATEWAY_PATH not in path:
        return None
    try:
        body = json.loads(content)
    except ValueError:
        return None
    if not isinstance(body, dict) or not checks_signatures(body.get("model")):
        return None
    if not sign_steps(body.get("messages")):
        return None
    return json.dumps(body).encode("utf-8")


_installed = False


def install() -> None:
    """Every Gemini request this process sends carries a signature on each step. Idempotent."""
    global _installed
    if _installed:
        return
    import importlib

    for name in ("httpx", "httpx2"):
        try:
            module = importlib.import_module(name)
        except ImportError:
            continue
        _patch(module)
    _installed = True


def _signed(module, request):
    """`request`, or a copy of it with its Gemini steps signed."""
    try:
        content = request.content
    except Exception:  # A streamed body, which no framework sends for a model call.
        return request
    body = signed_body(request.method, str(request.url), content)
    if body is None:
        return request
    headers = [
        (key, value)
        for key, value in request.headers.multi_items()
        if key.lower() not in ("content-length", "transfer-encoding")
    ]
    return module.Request(
        request.method, request.url, headers=headers, content=body, extensions=request.extensions
    )


def _patch(module) -> None:
    client, async_client = module.Client, module.AsyncClient
    sync_send = client.send
    async_send = async_client.send

    def send(self, request, *args, **kwargs):
        return sync_send(self, _signed(module, request), *args, **kwargs)

    async def asend(self, request, *args, **kwargs):
        return await async_send(self, _signed(module, request), *args, **kwargs)

    client.send = send
    async_client.send = asend

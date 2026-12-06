"""A model call that fails for a passing reason is asked again, by itself, and the turn carries on.

The same policy as the TypeScript engine (`agent-langgraph-ts/src/retry.ts`), rule for rule, so a
Bot behaves the same whichever engine runs it.

WHAT THE LEADERS DO, AND SO WHAT THIS DOES (each read 2026-12-05):
 - Claude Code retries a dropped connection, a server error, an overloaded answer, a request
   timeout and a passing 429 up to 10 times with exponential backoff before it shows an error; a
   connection that drops before any part of the answer is complete is asked again and the turn
   continues; a stalled stream is aborted and asked again at most once; a gateway's spend-limit 429
   "isn't a throttle" (https://code.claude.com/docs/en/errors). Ten by default
   (`CLAUDE_CODE_MAX_RETRIES`, https://code.claude.com/docs/en/env-vars), from 500 ms and at most
   32 s apart. So `RETRIES`, `STALL_RETRIES`, `FIRST_WAIT_MS`, `LONGEST_WAIT_MS`.
 - Anthropic's and OpenAI's own SDKs retry 408, 409, 429 and every 5xx and nothing else, read the
   wait the provider asked for from `retry-after-ms` and then `retry-after` (seconds or an HTTP
   date), and keep to `x-should-retry` when it says false
   (https://raw.githubusercontent.com/anthropics/anthropic-sdk-python/main/src/anthropic/_base_client.py,
   https://raw.githubusercontent.com/openai/openai-python/main/src/openai/_base_client.py). Their
   jitter takes off up to a quarter; this one moves a quarter either way, as the TypeScript engine.
 - Portkey's gateway honours a Retry-After only up to 60 seconds; a longer one fails the request at
   once (https://portkey.ai/docs/product/ai-gateway/automatic-retries). So a provider asking for
   longer than `LONGEST_ASKED_WAIT_MS` is told to the person, not waited out.
 - A 429 is retried only when it is a passing throttle (`THROTTLE_RETRIES`). Out of credit, a quota
   or a spend limit (OpenAI's `insufficient_quota`, a billing or credit message) is said at once, as
   is a bad key (401, 403) and any other 4xx.
 - Anthropic's recovery for a stream interrupted part way: keep what was received and ask again with
   a user message that says the response was interrupted and to continue from where it left off.
   "Tool use and thinking blocks cannot be partially recovered"
   (https://platform.claude.com/docs/en/build-with-claude/streaming, "Error recovery"). So a step
   whose answer broke after it began to speak is asked again with its words so far and `CONTINUE`;
   the words stay on the person's screen, under the same message, and the step's message holds them
   followed by what the next try said. A call the broken try was still writing is closed on the
   stream (`ToolAwareAgent`), never run, and the step is asked again for it: a call only runs once
   its step is whole, so none is ever run twice.

ONE OWNER OF RETRIES. The provider SDKs' own retries are switched off where the client is built
(`main._retries`), so a failure is asked again here and nowhere else: ten tries, not ten times three.
A run the server retries itself (`openbotSendOnce`) is asked once, as before.

WHAT THE PERSON SEES: while a step waits to be asked again, the run sends AG-UI's own CUSTOM event
`openbot.reconnecting` (`{attempt, attempts, retryInMs}`), and `openbot.reconnected` once the answer
is coming again. Plain AG-UI, so any Bot can send it and the app draws it the same for all. Only
when the tries are used up does the run end with its RUN_ERROR, as before.
"""

from __future__ import annotations

import asyncio
import errno
import json
import logging
import math
import random
import re
import socket
import time
from dataclasses import dataclass
from email.utils import parsedate_to_datetime
from typing import Callable

logger = logging.getLogger(__name__)

# How many times a failed call is asked again, at most: Claude Code's ten.
RETRIES = 10
# A stream that went silent until OpenBot's gateway gave up on it: asked again once.
STALL_RETRIES = 1
# A passing 429: asked again at most this many times, each after the wait the provider asked.
THROTTLE_RETRIES = 3
# A connection that never opened (refused, no answer to connect): asked again twice, as the SDKs do.
UNREACHED_RETRIES = 2
# The first wait, then doubled each time: Claude Code's 500 ms.
FIRST_WAIT_MS = 500
# The longest wait between two tries: Claude Code's 32 s.
LONGEST_WAIT_MS = 32_000
# A provider asking for a longer wait than this is told to the person, not waited out.
LONGEST_ASKED_WAIT_MS = 60_000

# The AG-UI CUSTOM event a run sends while it waits to ask its model again.
RECONNECTING = "openbot.reconnecting"
# The AG-UI CUSTOM event a run sends once the model's answer is coming again.
RECONNECTED = "openbot.reconnected"

# What a step is asked when its answer broke after it had begun to speak: what it said, as its own
# message, then this. Written for the model; the same words as the TypeScript engine's.
CONTINUE = (
    "Your previous response was interrupted by a dropped connection right after the words above. "
    "Continue from exactly where it left off. Do not repeat anything you already said."
)

# OpenBot's gateway giving up on a provider that went silent.
SILENT = re.compile(
    r"openbot_model_silent|sent nothing for [\d.]+ seconds?, so OpenBot stopped waiting",
    re.IGNORECASE,
)

# Words that say the money or the quota ran out: never a passing 429. The same as retry.ts.
SPENT = re.compile(
    r"no credits remaining|credit[_ ]balance|insufficient[_ ]quota|used all available credits"
    r"|spending limit|spend limit|exceeded your current quota|usage limits?"
    r"|purchase (more )?credits|out of usage|billing",
    re.IGNORECASE,
)

# A connection that broke once the answer had begun, by the class httpx, httpcore and the SDKs
# raise (the same names in `httpx`, `httpx2` and `httpcore`).
_BROKEN_CLASSES = frozenset(
    {"ReadError", "WriteError", "RemoteProtocolError", "ReadTimeout", "WriteTimeout", "PoolTimeout"}
)
# A connection that never opened.
_UNREACHED_CLASSES = frozenset({"ConnectError", "ConnectTimeout"})
# The SDKs' own connection errors (OpenAI's and Anthropic's), which wrap one of the above.
_SDK_CONNECTION_CLASSES = frozenset({"APIConnectionError", "APITimeoutError"})
_BROKEN_WORDS = re.compile(
    r"^connection error\.?$|peer closed connection|reset by peer|incomplete chunked read"
    r"|server disconnected|^request timed out\.?$",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class Passing:
    """A failure worth asking again for: its kind, and the wait the provider asked for, if any."""

    kind: str  # "dropped" | "unreached" | "stalled" | "server" | "throttled"
    asked_ms: int | None = None


@dataclass(frozen=True)
class Next:
    """The wait before the next try, and which try of its kind it is."""

    wait_ms: int
    attempt: int
    attempts: int


def links(error: BaseException) -> list[BaseException]:
    """The error and every error it was raised from or while handling."""
    seen: set[int] = set()
    out: list[BaseException] = []
    current: BaseException | None = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        out.append(current)
        cause = current.__cause__
        if cause is None and not current.__suppress_context__:
            cause = current.__context__
        current = cause
    return out


def _attribute(value, name):
    """An attribute, or None: httpx raises RuntimeError for an error's missing request."""
    try:
        return getattr(value, name, None)
    except RuntimeError:
        return None


def status_of(link: BaseException) -> int | None:
    """The HTTP error status a provider answered with, as each SDK keeps it."""
    response = _attribute(link, "response")
    for value in (
        _attribute(link, "status_code"),  # OpenAI, Anthropic
        _attribute(link, "code"),  # Google's `APIError`; OpenAI's `code` is a string
        _attribute(response, "status_code"),
    ):
        if isinstance(value, int) and not isinstance(value, bool) and 400 <= value <= 599:
            return value
    return None


def _headers(link: BaseException):
    return _attribute(_attribute(link, "response"), "headers")


def _header(headers, name: str) -> str | None:
    if headers is None:
        return None
    try:
        value = headers.get(name)
    except (AttributeError, TypeError):
        return None
    return value.strip() if isinstance(value, str) and value.strip() else None


def asked_wait_ms(error: BaseException, now: Callable[[], float] = time.time) -> int | None:
    """How long the provider asked to wait (`retry-after-ms`, then `retry-after` as seconds or an
    HTTP date), on the error or anything it wraps."""
    for link in links(error):
        headers = _headers(link)
        finer = _header(headers, "retry-after-ms")
        if finer is not None:
            try:
                value = float(finer)
            except ValueError:
                value = math.nan
            if math.isfinite(value) and value >= 0:
                return math.ceil(value)
        asked = _header(headers, "retry-after")
        if asked is None:
            continue
        if re.fullmatch(r"\d+(?:\.\d+)?", asked):
            return math.ceil(float(asked) * 1000)
        try:
            at = parsedate_to_datetime(asked).timestamp()
        except (TypeError, ValueError, IndexError):
            continue
        return max(0, math.ceil((at - now()) * 1000))
    return None


def _told_not_to(error: BaseException) -> bool:
    """Whether whoever answered said not to ask again (`x-should-retry: false`)."""
    return any(_header(_headers(link), "x-should-retry") == "false" for link in links(error))


def _said(link: BaseException) -> str:
    """Everything an error says about itself: its message and its body."""
    parts = [str(link)]
    for name in ("body", "details", "message"):
        value = _attribute(link, name)
        if isinstance(value, str):
            parts.append(value)
        elif isinstance(value, (dict, list)):
            try:
                parts.append(json.dumps(value))
            except (TypeError, ValueError):
                pass
    return " ".join(parts)


def _kinds(link: BaseException) -> str:
    """The kinds a provider's error names: Anthropic's `type`, OpenAI's `type` and `code`, Google's
    `status`."""
    body = _attribute(link, "body")
    if not isinstance(body, dict):
        body = _attribute(link, "details")
    body = body if isinstance(body, dict) else {}
    nested = body.get("error") if isinstance(body.get("error"), dict) else {}
    values = [
        body.get("type"),
        body.get("code"),
        nested.get("type"),
        nested.get("code"),
        nested.get("status"),
        _attribute(link, "type"),
        _attribute(link, "code"),
        _attribute(link, "status"),
    ]
    return " ".join(value for value in values if isinstance(value, str)).lower()


def _class_names(link: BaseException) -> set[str]:
    return {cls.__name__ for cls in type(link).__mro__}


def passing_failure(error: BaseException) -> Passing | None:
    """The passing failure a model call ended with, or None when asking again would not help: a
    key, a quota, out of credit, a request the provider could not take, an address that does not
    exist."""
    chain = links(error)
    text = " ".join(_said(link) for link in chain)
    if SILENT.search(text):
        return Passing("stalled")
    for link in chain:
        status = status_of(link)
        if status is None:
            continue
        if _told_not_to(error):
            return None
        if status == 429:
            if SPENT.search(text) or re.search(r"insufficient_quota|billing", _kinds(link)):
                return None
            return Passing("throttled", asked_wait_ms(error))
        # 408 a request timeout, 409 a lock the provider said to retry, 5xx and 529 overloaded.
        if status in (408, 409) or status >= 500:
            return Passing("server", asked_wait_ms(error))
        return None
    # A provider's error part way through a stream that began with a 200 has no status: its kind
    # says (Anthropic's `overloaded_error` event, OpenAI's `server_error`).
    for link in chain:
        kind = _kinds(link)
        if not kind:
            continue
        if re.search(r"rate_limit|too_many_requests", kind) and not SPENT.search(text):
            return Passing("throttled")
        if re.search(r"overloaded|server_error|api_error|internal|unavailable|timeout", kind):
            return Passing("server")
        if "error" in kind:
            return None
    # A name that does not resolve is a wrong address, not a passing failure; a resolver that could
    # not answer for now (EAI_AGAIN) is.
    for link in chain:
        if isinstance(link, socket.gaierror):
            return Passing("unreached") if link.errno == socket.EAI_AGAIN else None
    for link in chain:
        names = _class_names(link)
        if names & _UNREACHED_CLASSES or isinstance(link, ConnectionRefusedError):
            return Passing("unreached")
        if names & _BROKEN_CLASSES or isinstance(
            link, (ConnectionResetError, BrokenPipeError, ConnectionAbortedError, TimeoutError)
        ):
            return Passing("dropped")
        if isinstance(link, OSError) and link.errno in (errno.EHOSTUNREACH, errno.ENETUNREACH):
            return Passing("unreached")
    for link in chain:
        if _class_names(link) & _SDK_CONNECTION_CLASSES:
            return Passing("dropped")
        if _BROKEN_WORDS.search(str(link).strip()):
            return Passing("dropped")
    return None


def tries_for(kind: str) -> int:
    """How many tries each kind of failure gets, at most."""
    if kind == "stalled":
        return STALL_RETRIES
    if kind == "throttled":
        return THROTTLE_RETRIES
    if kind == "unreached":
        return UNREACHED_RETRIES
    return RETRIES


_timing = {"first_wait_ms": FIRST_WAIT_MS, "longest_wait_ms": LONGEST_WAIT_MS}


def use_retry_timing(*, first_wait_ms: int | None = None, longest_wait_ms: int | None = None):
    """Sets how long a step waits between tries, and returns what puts it back. Tests only, so a
    test of ten tries does not wait two minutes; the default is Claude Code's."""
    before = dict(_timing)
    if first_wait_ms is not None:
        _timing["first_wait_ms"] = first_wait_ms
    if longest_wait_ms is not None:
        _timing["longest_wait_ms"] = longest_wait_ms

    def restore():
        _timing.clear()
        _timing.update(before)

    return restore


class Retries:
    """One step's tries: how many it has made, and how long to wait before the next one, if any."""

    def __init__(self, random_number: Callable[[], float] = random.random):
        self.count = 0
        self._by_kind: dict[str, int] = {}
        self._random = random_number

    def next(self, failure: Passing) -> Next | None:
        """The wait before the next try of a call that failed this way, or None when it has had its
        tries: the kind's own number of them, and never more than `RETRIES` in all."""
        of_kind = self._by_kind.get(failure.kind, 0)
        attempts = tries_for(failure.kind)
        if of_kind >= attempts or self.count >= RETRIES:
            return None
        if failure.asked_ms is not None and failure.asked_ms > LONGEST_ASKED_WAIT_MS:
            return None
        self._by_kind[failure.kind] = of_kind + 1
        self.count += 1
        backoff = min(
            _timing["longest_wait_ms"], _timing["first_wait_ms"] * 2 ** (self.count - 1)
        )
        # A quarter either way, so a fleet that broke together does not ask again together.
        jittered = round(backoff * (0.75 + self._random() * 0.5))
        return Next(
            wait_ms=failure.asked_ms if failure.asked_ms is not None else jittered,
            attempt=of_kind + 1,
            attempts=attempts,
        )


# Blocks a provider puts first in an answer, which a carried-on step's earlier words go after.
_LEADING = frozenset({"thinking", "redacted_thinking", "reasoning"})


def _words(content) -> str:
    """The words a chunk says: its text, never its thinking or a call."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(
            part.get("text", "")
            if isinstance(part, dict) and part.get("type") in ("text", "output_text")
            else (part if isinstance(part, str) else "")
            for part in content
        )
    return ""


def carried_on(answer, before: str, message_id: str | None):
    """A step's answer, carried on from a try that broke after saying `before`: the words said
    first, then what the try that answered said, under the message the person has been reading.
    Thinking stays first, where Anthropic asks for it, and nothing else of the answer moves."""
    if not before:
        return answer
    content = answer.content
    if isinstance(content, str):
        content = before + content
    else:
        blocks = list(content)
        at = next(
            (
                index
                for index, block in enumerate(blocks)
                if not (isinstance(block, dict) and block.get("type") in _LEADING)
            ),
            len(blocks),
        )
        content = [*blocks[:at], {"type": "text", "text": before}, *blocks[at:]]
    update = {"content": content}
    if message_id:
        update["id"] = message_id
    return answer.model_copy(update=update)


def _heard():
    """A listener for one try: the words it streamed, whether it began a call, and its message id.

    A plain callback handler, not a streaming one: it makes no call stream that would not have, and
    hears every chunk of one that does (the AG-UI endpoint streams every call).
    """
    from langchain_core.callbacks import AsyncCallbackHandler

    class Heard(AsyncCallbackHandler):
        def __init__(self):
            self.words = ""
            self.calling = False
            self.message_id = None

        async def on_llm_new_token(self, token, *, chunk=None, **kwargs):
            message = getattr(chunk, "message", None)
            if message is None:
                return
            if self.message_id is None and isinstance(getattr(message, "id", None), str):
                self.message_id = message.id
            self.words += _words(message.content)
            if getattr(message, "tool_call_chunks", None):
                self.calling = True

    return Heard()


async def _tell(name: str, value: dict) -> None:
    """An AG-UI CUSTOM event, through the graph's own callbacks; nothing outside a run."""
    from langchain_core.callbacks import adispatch_custom_event

    try:
        await adispatch_custom_event(name, value)
    except RuntimeError:
        # No run to tell (the node called on its own, as some tests do).
        return


async def ask(model, messages, *, retries: bool = True):
    """One step's model call, asked again for a passing failure, as `retry.ts` does.

    `retries` is false for a run the server retries itself (`openbotSendOnce`): asked once.
    """
    from langchain_core.messages import AIMessage, HumanMessage
    from langchain_core.runnables.config import ensure_config, merge_configs

    tries = Retries()
    said = ""
    message_id = None
    while True:
        heard = _heard()
        asked = (
            [*messages, AIMessage(content=said), HumanMessage(content=CONTINUE)]
            if said.strip()
            else messages
        )
        try:
            answer = await model.ainvoke(
                asked, config=merge_configs(ensure_config(), {"callbacks": [heard]})
            )
        except Exception as error:
            passing = passing_failure(error) if retries else None
            following = tries.next(passing) if passing else None
            if following is None:
                if passing and tries.count:
                    logger.warning(
                        json.dumps(
                            {
                                "type": "model-call-retries-used-up",
                                "kind": passing.kind,
                                "retries": tries.count,
                            }
                        )
                    )
                raise
            if heard.words and message_id is None:
                message_id = heard.message_id
            said += heard.words
            await _tell(
                RECONNECTING,
                {
                    "attempt": following.attempt,
                    "attempts": following.attempts,
                    "retryInMs": following.wait_ms,
                },
            )
            # The error's class only: its message can carry an address, its body a request.
            logger.warning(
                json.dumps(
                    {
                        "type": "model-call-retrying",
                        "kind": passing.kind,
                        "attempt": following.attempt,
                        "attempts": following.attempts,
                        "waitMs": following.wait_ms,
                        "said": bool(said),
                        "calling": heard.calling,
                        "error": type(error).__name__,
                    }
                )
            )
            await asyncio.sleep(following.wait_ms / 1000)
            continue
        if tries.count:
            logger.warning(json.dumps({"type": "model-call-recovered", "retries": tries.count}))
        return carried_on(answer, said, message_id)

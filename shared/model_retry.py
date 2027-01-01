"""OpenBot's one retry policy for a model call, read from `model-retry.json`, for the Python Bots.

The twin of `shared/model-retry.ts`, which the built-in Bot, the LangGraph TypeScript engine and the
model gateway read. Both read every number and every pattern from the file beside them, and both are
held to the same real provider answers (`fixtures/provider-answers.json`): this one by
`agent-langgraph-agui/tests/test_shared_retry_policy.py`, that one by `tests/model-retry.test.ts`.
A rule written here and not in the file is a rule the TypeScript engines don't keep, so the numbers
and the words live in the file and only the reading of an SDK's error shape lives here.

It sorts one answer from a provider into TEMPORARY (asked again, after a wait), NEEDS THE PERSON
(never asked again: add credit, wait out a daily quota, fix a key) or OTHER (a request the provider
can't take, a bug: not asked again). Why each rule is what it is, with the leaders' published
behaviour it follows, is written once, in `model-retry.ts`.

A wrong or missing file stops the process at import with the path of the offending key, as
`model_providers.py` does, rather than at the first model call that fails.
"""

from __future__ import annotations

import errno
import json
import math
import random
import re
import socket
import time
from dataclasses import dataclass
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any, Callable

_WHERE = "shared/model-retry.json"

KINDS: tuple[str, ...] = ("throttled", "server", "dropped", "stalled", "unreached")
MODES: tuple[str, ...] = ("attended", "unattended")
_PATTERNS: tuple[str, ...] = (
    "silent",
    "spent",
    "spentKinds",
    "setup",
    "setupKinds",
    "notSpent",
    "tooLong",
    "notTooLong",
    "tooLarge",
    "wrongKey",
    "daily",
    "throttleKinds",
    "serverKinds",
    "googleQuota",
    "googlePerMinute",
    "googleNoQuota",
    "brokenWords",
)


def _number(value: Any, where: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value < 0:
        raise RuntimeError(f"{_WHERE}: {where} must be a number, zero or more.")
    return value


def _load() -> dict[str, Any]:
    path = Path(__file__).resolve().with_name("model-retry.json")
    if not path.is_file():
        raise FileNotFoundError(
            f"{_WHERE} not found at {path}. The file sits beside this loader in shared/; a Bot "
            "without it has no retry policy to keep."
        )
    try:
        policy = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        raise RuntimeError(f"{_WHERE} at {path} is not JSON: {error}") from error
    if not isinstance(policy, dict):
        raise RuntimeError(f"{_WHERE} at {path} must hold an object.")
    for key in ("retries", "firstWaitMs", "longestWaitMs", "jitter"):
        _number(policy.get(key), key)
    for group, names in (("triesByKind", KINDS), ("longestAskedWaitMs", MODES)):
        values = policy.get(group)
        if not isinstance(values, dict):
            raise RuntimeError(f"{_WHERE}: {group} must be an object.")
        for name in names:
            _number(values.get(name), f"{group}.{name}")
    patterns = policy.get("patterns")
    if not isinstance(patterns, dict):
        raise RuntimeError(f"{_WHERE}: patterns must be an object.")
    for name in _PATTERNS:
        if not isinstance(patterns.get(name), str) or not patterns[name]:
            raise RuntimeError(f"{_WHERE}: patterns.{name} must be a non-empty string.")
    for key in ("brokenCodes", "unreachedCodes"):
        codes = policy.get(key)
        if not isinstance(codes, list) or not all(isinstance(code, str) for code in codes):
            raise RuntimeError(f"{_WHERE}: {key} must be a list of strings.")
    statuses = policy.get("unreachedStatuses")
    if not isinstance(statuses, list) or not all(
        isinstance(status, int) and not isinstance(status, bool) for status in statuses
    ):
        raise RuntimeError(f"{_WHERE}: unreachedStatuses must be a list of HTTP statuses.")
    overload = policy.get("overload")
    if not isinstance(overload, dict):
        raise RuntimeError(f"{_WHERE}: overload must be an object.")
    overload_statuses = overload.get("statuses")
    if not isinstance(overload_statuses, list) or not all(
        isinstance(status, int) and not isinstance(status, bool) for status in overload_statuses
    ):
        raise RuntimeError(f"{_WHERE}: overload.statuses must be a list of numbers.")
    if not isinstance(overload.get("words"), str) or not overload["words"]:
        raise RuntimeError(f"{_WHERE}: overload.words must be a non-empty string.")
    for key in ("backgroundRetries", "inARowBeforeFallback"):
        _number(overload.get(key), f"overload.{key}")
    return policy


RETRY_POLICY: dict[str, Any] = _load()

# How many times a failed call is asked again, at most: Claude Code's ten.
RETRIES: int = RETRY_POLICY["retries"]


def _pattern(name: str) -> re.Pattern[str]:
    return re.compile(RETRY_POLICY["patterns"][name], re.IGNORECASE)


SILENT = _pattern("silent")
SPENT = _pattern("spent")
SPENT_KINDS = _pattern("spentKinds")
SETUP = _pattern("setup")
SETUP_KINDS = _pattern("setupKinds")
NOT_SPENT = _pattern("notSpent")
TOO_LONG = _pattern("tooLong")
NOT_TOO_LONG = _pattern("notTooLong")
TOO_LARGE = _pattern("tooLarge")
WRONG_KEY = _pattern("wrongKey")
DAILY = _pattern("daily")
THROTTLE_KINDS = _pattern("throttleKinds")
SERVER_KINDS = _pattern("serverKinds")
GOOGLE_QUOTA = _pattern("googleQuota")
GOOGLE_NO_QUOTA = _pattern("googleNoQuota")
BROKEN_WORDS = _pattern("brokenWords")
BROKEN_CODES = frozenset(RETRY_POLICY["brokenCodes"])
UNREACHED_STATUSES = frozenset(RETRY_POLICY["unreachedStatuses"])
UNREACHED_CODES = frozenset(RETRY_POLICY["unreachedCodes"])


def is_unreached_status(status: int | None) -> bool:
    """Whether a status is a proxy in front of the model's address saying nothing is there
    (Cloudflare's 521, 522, 523 and 530): the address is down or gone."""
    return status is not None and status in UNREACHED_STATUSES


@dataclass(frozen=True)
class SortedAnswer:
    """One answer, sorted: `cls` is "temporary", "needs_person" or "other". A temporary one has its
    `kind` and, when the provider asked for one, the wait in `asked_ms`; one that needs the person
    has its `reason`: "spend", "daily_quota", "billing" or "key"."""

    cls: str
    kind: str | None = None
    reason: str | None = None
    asked_ms: int | None = None

    def as_dict(self) -> dict[str, Any]:
        """As `model-retry.ts` writes it, with `asked_ms` for its `askedMs`."""
        out: dict[str, Any] = {"class": self.cls}
        for name in ("kind", "reason", "asked_ms"):
            value = getattr(self, name)
            if value is not None:
                out[name] = value
        return out


OTHER = SortedAnswer("other")


def _temporary(kind: str, asked_ms: int | None = None) -> SortedAnswer:
    return SortedAnswer("temporary", kind=kind, asked_ms=asked_ms)


def _needs_person(reason: str) -> SortedAnswer:
    return SortedAnswer("needs_person", reason=reason)


@dataclass(frozen=True)
class Passing:
    """A failure worth asking again for: its kind, and the wait the provider asked for, if any."""

    kind: str  # "throttled" | "server" | "dropped" | "stalled" | "unreached"
    asked_ms: int | None = None


@dataclass(frozen=True)
class Next:
    """The wait before the next try, and which try of its kind it is."""

    wait_ms: int
    attempt: int
    attempts: int


# ------------------------------------------------------------------------------------------------
# Reading one answer.
# ------------------------------------------------------------------------------------------------


def header_of(headers: Any, name: str) -> str | None:
    """A header from any shape an SDK keeps them in: httpx's `Headers`, or a plain mapping, whose
    names are matched whatever their case."""
    if headers is None:
        return None
    value = None
    try:
        value = headers.get(name)
    except (AttributeError, TypeError):
        value = None
    if value is None and hasattr(headers, "items"):
        try:
            value = next(
                (v for k, v in headers.items() if isinstance(k, str) and k.lower() == name),
                None,
            )
        except (AttributeError, TypeError):
            value = None
    return value.strip() if isinstance(value, str) and value.strip() else None


_UNIT_MS = {"h": 3_600_000, "m": 60_000, "s": 1000, "ms": 1}
_BARE = re.compile(r"^\d+(?:\.\d+)?(?:e[+-]?\d+)?$", re.IGNORECASE)
_PART = re.compile(r"(\d+(?:\.\d+)?)(ms|h|m|s)", re.IGNORECASE)
_RETRY_DELAY = re.compile(r'"retryDelay"\s*:\s*"([^"]+)"', re.IGNORECASE)
_SAID_WAIT = re.compile(
    r"(?:retry|try again)\s+(?:in|after)\s+~?((?:\d+(?:\.\d+)?(?:e[+-]?\d+)?)"
    r"(?:(?:ms|h|m|s)(?:\d+(?:\.\d+)?(?:ms|h|m|s))*)?)\s*"
    r"(milliseconds?|ms|seconds?|secs?|minutes?|mins?|hours?)?",
    re.IGNORECASE,
)


def duration_ms(text: str, unit_word: str | None = None) -> int | None:
    """A duration as a provider writes it, in milliseconds: Google's "8h20m31.19s", "10.23s" and
    "326.4ms", OpenAI's "7m12s", or a bare number with its unit in words ("2 seconds")."""
    if _BARE.match(text):
        bare = float(text)
        if math.isfinite(bare):
            unit = (unit_word or "s").lower()
            if unit.startswith("ms") or unit.startswith("milli"):
                scale = 1
            elif unit.startswith("m"):
                scale = 60_000
            elif unit.startswith("h"):
                scale = 3_600_000
            else:
                scale = 1000
            return math.ceil(bare * scale)
    total = 0.0
    found = False
    for value, unit in _PART.findall(text):
        total += float(value) * _UNIT_MS.get(unit.lower(), 0)
        found = True
    return math.ceil(total) if found else None


def asked_wait_ms(headers: Any, text: str, now: Callable[[], float] = time.time) -> int | None:
    """How long the provider asked to wait: `retry-after-ms`, then `retry-after` (seconds or an HTTP
    date), then the body's own words, as Google sends it (`"retryDelay": "39s"`, "Please retry in
    10.2s") and others write it ("try again in 7m12s", "try again after 2 seconds")."""
    finer = header_of(headers, "retry-after-ms")
    if finer is not None:
        try:
            value = float(finer)
        except ValueError:
            value = math.nan
        if math.isfinite(value) and value >= 0:
            return math.ceil(value)
    asked = header_of(headers, "retry-after")
    if asked is not None:
        if re.fullmatch(r"\d+(?:\.\d+)?", asked):
            return math.ceil(float(asked) * 1000)
        try:
            at = parsedate_to_datetime(asked).timestamp()
        except (TypeError, ValueError, IndexError):
            at = None
        if at is not None:
            return max(0, math.ceil((at - now()) * 1000))
    delay = _RETRY_DELAY.search(text)
    if delay:
        ms = duration_ms(delay.group(1))
        if ms is not None:
            return ms
    said = _SAID_WAIT.search(text)
    if said:
        return duration_ms(said.group(1), said.group(2))
    return None


def quota_of(text: str, kinds: str = "") -> str | None:
    """Whether a 429 (or a refusal of no status that names a limit) is a quota the person has to
    deal with: "spend" or "daily_quota", or None when it is a throttle that passes."""
    if NOT_SPENT.search(text):
        return None
    # Google says which limit in its QuotaFailure; its message says "billing" for every one of them.
    if GOOGLE_QUOTA.search(text):
        if GOOGLE_NO_QUOTA.search(text):
            return "spend"
        if DAILY.search(text):
            return "daily_quota"
        return None
    if SPENT_KINDS.search(kinds) or SPENT.search(text):
        return "spend"
    if DAILY.search(text):
        return "daily_quota"
    return None


def is_setup_problem(text: str, kinds: str = "") -> bool:
    """Whether the provider says it is not set up to serve this model for this account (a router
    with no provider key for it, a plan or region it needs). Why, with the Cloud answer: model-retry.ts."""
    return bool(SETUP.search(text) or SETUP_KINDS.search(kinds))


def person_must_fix(text: str, kinds: str = "") -> str | None:
    """THE ONE RULE for an answer whose status looks temporary (408, 409, 429, 5xx, or an error
    part way through a stream): words that say only the person can fix it decide before the status.
    The same order as `personMustFix` in model-retry.ts."""
    quota = quota_of(text, kinds)
    if quota:
        return quota
    if WRONG_KEY.search(text) or WRONG_KEY.search(kinds):
        return "key"
    if is_setup_problem(text, kinds):
        return "setup"
    return None


def sort_provider_answer(
    status: int | None,
    headers: Any,
    text: str,
    kinds: str = "",
    now: Callable[[], float] = time.time,
) -> SortedAnswer:
    """One answer a provider gave, sorted: its HTTP status, its headers, everything it said as text,
    and the kinds its error body names (Anthropic's `type`, OpenAI's `type` and `code`, Google's
    `status`)."""
    kinds = (kinds or "").lower()
    told_not_to = header_of(headers, "x-should-retry") == "false"
    # OpenBot's gateway gave up on a provider that went silent: streamed again once.
    if SILENT.search(text):
        return _temporary("stalled")
    if status is None:
        return OTHER
    if status == 429:
        must_fix = person_must_fix(text, kinds)
        if must_fix:
            return _needs_person(must_fix)
        # A request too large for the limit itself: the same request gets the same answer.
        too_long = TOO_LONG.search(text) and not NOT_TOO_LONG.search(text)
        if told_not_to or too_long or TOO_LARGE.search(text):
            return OTHER
        return _temporary("throttled", asked_wait_ms(headers, text, now))
    if status == 402:
        return _needs_person("billing")
    if 400 <= status < 500 and status not in (408, 409):
        quota = quota_of(text, kinds)
        if quota:
            return _needs_person(quota)
        # A key the provider won't take: a 401 or 403, or a 400 that says so (Gemini, xAI).
        if status in (401, 403) or WRONG_KEY.search(text) or WRONG_KEY.search(kinds):
            return _needs_person("key")
        if is_setup_problem(text, kinds):
            return _needs_person("setup")
        # Every other 4xx: the same request is refused again. Never asked again, whatever it says.
        return OTHER
    # A 408, a 409 or a 5xx: what it says decides before its status. OpenAI's ChatGPT plan answers
    # its usage limit with a 500 (OpenBot Cloud, 2026-12-14). Why, with sources: model-retry.ts.
    must_fix = person_must_fix(text, kinds)
    if must_fix:
        return _needs_person(must_fix)
    if told_not_to:
        return OTHER
    # A proxy in front of the model's address saying nothing is there (Cloudflare's 530).
    if is_unreached_status(status):
        return _temporary("unreached")
    if status in (408, 409) or status >= 500:
        return _temporary("server", asked_wait_ms(headers, text, now))
    return OTHER


# ------------------------------------------------------------------------------------------------
# Reading a thrown error, in any Python SDK's shape.
# ------------------------------------------------------------------------------------------------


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


def _attribute(value: Any, name: str) -> Any:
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
        _attribute(link, "code"),  # google-genai's `APIError`; OpenAI's `code` is a string
        _attribute(response, "status_code"),
    ):
        if isinstance(value, int) and not isinstance(value, bool) and 400 <= value <= 599:
            return value
    return None


def _headers(link: BaseException) -> Any:
    return _attribute(_attribute(link, "response"), "headers")


def _said(link: BaseException) -> str:
    """Everything an error says about itself: its message and its body, whatever shape it has."""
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
    """The kinds a link's error body names, at any depth of `error`, as `kindsOf` in
    model-retry.ts reads them."""
    bodies = []
    for name in ("body", "details"):
        value = _attribute(link, name)
        if isinstance(value, str):
            try:
                value = json.loads(value)
            except ValueError:
                continue
        bodies.append(value)
    kinds: list[str] = []
    for body in bodies:
        if isinstance(body, list):
            body = body[0] if body else None
        level = body if isinstance(body, dict) else None
        depth = 0
        while level is not None and depth < 4:
            details = level.get("details")
            for value in (
                level.get("type"),
                level.get("code"),
                level.get("status"),
                details.get("error_code") if isinstance(details, dict) else None,
            ):
                if isinstance(value, str) and value != "error":
                    kinds.append(value)
            nested = level.get("error")
            level = nested if isinstance(nested, dict) else None
            depth += 1
    kind = _attribute(link, "type")
    if isinstance(kind, str):
        kinds.append(kind)
    return " ".join(kinds).lower()


def _code_status(value: Any) -> int | None:
    """An HTTP status written as an error's `code`: a number, or its three digits."""
    if isinstance(value, str) and re.fullmatch(r"[45]\d\d", value):
        value = int(value)
    if isinstance(value, int) and not isinstance(value, bool) and 400 <= value <= 599:
        return value
    return None


def _body_status(link: BaseException) -> int | None:
    """The HTTP status a provider's error sent inside a stream gives as its `code` (Google's
    `{"code": 503, …}`, OpenRouter's `{"code": 502, …}`, LiteLLM's `"code": "500"`), as
    `bodyStatusOf` in model-retry.ts reads it."""
    for name in ("body", "details"):
        value = _attribute(link, name)
        if isinstance(value, str):
            try:
                value = json.loads(value)
            except ValueError:
                continue
        if isinstance(value, list):
            value = value[0] if value else None
        level = value if isinstance(value, dict) else None
        depth = 0
        while level is not None and depth < 4:
            status = _code_status(level.get("code"))
            if status is not None:
                return status
            nested = level.get("error")
            level = nested if isinstance(nested, dict) else None
            depth += 1
    return None


def _class_names(link: BaseException) -> set[str]:
    return {cls.__name__ for cls in type(link).__mro__}


def _code(link: BaseException) -> str | None:
    """The system's name for an OS-level failure (`ECONNRESET`, `EAI_AGAIN`), the spelling the
    policy's `brokenCodes` and `unreachedCodes` lists use."""
    if not isinstance(link, OSError) or not isinstance(link.errno, int):
        return None
    if isinstance(link, socket.gaierror):
        return "EAI_AGAIN" if link.errno == socket.EAI_AGAIN else "EAI_OTHER"
    return errno.errorcode.get(link.errno)


# Transport failures by the class httpx, httpcore (and their `httpx2` fork) raise.
_UNREACHED_CLASSES = frozenset({"ConnectError", "ConnectTimeout"})
# No answer in the client's time: a stall, asked again once (Claude Code re-sends a request that
# got no response headers by its first-byte deadline once).
_STALLED_CLASSES = frozenset({"ReadTimeout"})
_BROKEN_CLASSES = frozenset(
    {"ReadError", "WriteError", "RemoteProtocolError", "WriteTimeout", "PoolTimeout"}
)


def sort_model_failure(error: BaseException, now: Callable[[], float] = time.time) -> SortedAnswer:
    """A thrown model-call failure, sorted: the first answer in it with a status decides, else a
    provider's error sent part way through a stream (no status, its kind names it), else the
    connection itself. The same order as `sortModelFailure` in model-retry.ts."""
    chain = links(error)
    text = " ".join(_said(link) for link in chain)
    if SILENT.search(text):
        return _temporary("stalled")
    for link in chain:
        status = status_of(link)
        if status is None:
            continue
        headers = _headers(link)
        if headers is None:
            headers = next((h for h in map(_headers, chain) if h is not None), None)
        # Every link's words: an SDK's wrapper can carry what its cause's body said.
        return sort_provider_answer(status, headers, text, _kinds(link), now)
    # A provider's error part way through a stream that began with a 200, with its status as its code.
    for link in chain:
        status = _body_status(link)
        if status is not None:
            return sort_provider_answer(status, _headers(link), text, _kinds(link), now)
    # Else (Anthropic's `overloaded_error` event, OpenAI's `server_error`) its kind says.
    for link in chain:
        kinds = _kinds(link)
        if not kinds:
            continue
        # Words before kind, as for an answer with a status: a usage limit sent as a `server_error`.
        must_fix = person_must_fix(text, kinds)
        if must_fix:
            return _needs_person(must_fix)
        if THROTTLE_KINDS.search(kinds):
            return _temporary("throttled")
        if re.search(r"authentication|permission|invalid_api_key", kinds):
            return _needs_person("key")
        if SERVER_KINDS.search(kinds):
            return _temporary("server")
        if "error" in kinds:
            return OTHER
    for link in chain:
        code = _code(link)
        if code in UNREACHED_CODES:
            return _temporary("unreached")
        if code in BROKEN_CODES:
            return _temporary("dropped")
        # A name that does not resolve is a wrong address, not a moment to wait out.
        if code == "EAI_OTHER":
            return OTHER
    for link in chain:
        names = _class_names(link)
        if names & _UNREACHED_CLASSES or isinstance(link, ConnectionRefusedError):
            return _temporary("unreached")
        if names & _STALLED_CLASSES or isinstance(link, TimeoutError):
            return _temporary("stalled")
        if names & _BROKEN_CLASSES or isinstance(
            link, (ConnectionResetError, BrokenPipeError, ConnectionAbortedError)
        ):
            return _temporary("dropped")
    # The SDKs' own wrappers (OpenAI's and Anthropic's), when nothing they wrap said more.
    for link in chain:
        names = _class_names(link)
        if "APITimeoutError" in names:
            return _temporary("stalled")
        if "APIConnectionError" in names:
            return _temporary("dropped")
        if BROKEN_WORDS.search(str(link).strip()):
            return _temporary("dropped")
    return OTHER


def passing_failure(error: BaseException, now: Callable[[], float] = time.time) -> Passing | None:
    """The passing failure a model call ended with, or None when asking again would not help."""
    sorted_answer = sort_model_failure(error, now)
    if sorted_answer.cls != "temporary" or sorted_answer.kind is None:
        return None
    return Passing(sorted_answer.kind, sorted_answer.asked_ms)


# ------------------------------------------------------------------------------------------------
# A provider at capacity: the twin of `shared/model-overload.ts`, from the policy's `overload` table.
# ------------------------------------------------------------------------------------------------

OVERLOAD: dict[str, Any] = RETRY_POLICY["overload"]
_OVERLOAD_STATUSES = frozenset(OVERLOAD["statuses"])
_OVERLOAD_WORDS = re.compile(OVERLOAD["words"], re.IGNORECASE)
_STREAM_ERROR = re.compile(r'^event:\s*error\b|"type"\s*:\s*"error"|"error"\s*:\s*\{', re.MULTILINE)

# The header a caller of OpenBot's model gateway sends with a call nobody waits on: "background".
CALL_HEADER = "x-openbot-call"
# `openbot.model-fallback`'s category when a turn moved because its model was at capacity.
OVERLOADED_CATEGORY = "overloaded"
# How many overloads in a row move a call a person waits on to the fallback model: Claude Code's 3.
OVERLOADS_BEFORE_FALLBACK: int = OVERLOAD["inARowBeforeFallback"]


def is_overloaded_answer(status: int | None, text: str) -> bool:
    """Whether a provider's error answer says it is at capacity: a 529, or a server error that says
    so. Never a 429 or another 4xx, whatever its words."""
    if status is None:
        return False
    if status in _OVERLOAD_STATUSES:
        return True
    return status >= 500 and bool(_OVERLOAD_WORDS.search(text))


def is_overloaded_stream_error(text: str) -> bool:
    """Whether a stream's opening bytes are a provider's error event saying it is at capacity."""
    return bool(_STREAM_ERROR.search(text)) and bool(_OVERLOAD_WORDS.search(text))


def is_overloaded_failure(error: BaseException) -> bool:
    """Whether a thrown model-call failure is an overload, in any Python SDK's shape: a passing
    server failure with a 529 or an overload's words."""
    sorted_answer = sort_model_failure(error)
    if sorted_answer.cls != "temporary" or sorted_answer.kind != "server":
        return False
    chain = links(error)
    if any(status_of(link) in _OVERLOAD_STATUSES for link in chain):
        return True
    return bool(_OVERLOAD_WORDS.search(" ".join(_said(link) for link in chain)))


def asks_again_on_overload(priority: str, retries_so_far: int = 0) -> bool:
    """Whether a call is asked again after an overload: the person's ("foreground") always, a
    "background" one only up to the policy's `backgroundRetries` (none)."""
    return priority == "foreground" or retries_so_far < OVERLOAD["backgroundRetries"]


class OverloadStreak:
    """Overloads in a row on the person's calls: `saw` each answer, `due` after
    `OVERLOADS_BEFORE_FALLBACK` with none between."""

    def __init__(self) -> None:
        self.count = 0

    def saw(self, overloaded: bool) -> bool:
        self.count = self.count + 1 if overloaded else 0
        return self.due

    @property
    def due(self) -> bool:
        return self.count >= OVERLOADS_BEFORE_FALLBACK


# ------------------------------------------------------------------------------------------------
# The tries.
# ------------------------------------------------------------------------------------------------


def tries_for(kind: str) -> int:
    """How many tries each kind of failure gets, at most."""
    return RETRY_POLICY["triesByKind"][kind]


_timing = {
    "first_wait_ms": RETRY_POLICY["firstWaitMs"],
    "longest_wait_ms": RETRY_POLICY["longestWaitMs"],
}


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
    """One call's tries: how many it has made, and how long to wait before the next one, if any.

    `mode` is whether somebody is watching the run: an unattended one (a routine, a task) waits out
    a longer wait the provider asks for.
    """

    def __init__(
        self, mode: str = "attended", random_number: Callable[[], float] = random.random
    ):
        if mode not in MODES:
            raise ValueError(f"A run is attended or unattended, not {mode!r}.")
        self.mode = mode
        self.count = 0
        self._by_kind: dict[str, int] = {}
        self._random = random_number

    def next(self, failure: Passing) -> Next | None:
        """The wait before the next try of a call that failed this way, or None when it has had its
        tries (its kind's own number, never more than `RETRIES` in all), or when the provider asks
        for a longer wait than a run like this one waits out."""
        of_kind = self._by_kind.get(failure.kind, 0)
        attempts = tries_for(failure.kind)
        if of_kind >= attempts or self.count >= RETRIES:
            return None
        if (
            failure.asked_ms is not None
            and failure.asked_ms > RETRY_POLICY["longestAskedWaitMs"][self.mode]
        ):
            return None
        self._by_kind[failure.kind] = of_kind + 1
        self.count += 1
        backoff = min(
            _timing["longest_wait_ms"], _timing["first_wait_ms"] * 2 ** (self.count - 1)
        )
        # A share either way, so a fleet that broke together does not ask again together.
        spread = RETRY_POLICY["jitter"]
        # Rounded half up, as JavaScript's Math.round, not Python's half to even.
        jittered = math.floor(backoff * (1 - spread + self._random() * 2 * spread) + 0.5)
        return Next(
            wait_ms=(
                failure.asked_ms
                if failure.asked_ms is not None and failure.asked_ms > 0
                else jittered
            ),
            attempt=of_kind + 1,
            attempts=attempts,
        )

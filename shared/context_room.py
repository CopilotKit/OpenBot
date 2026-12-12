"""The one context room, for the Python Bots: what every engine keeps of a long run.

The twin of `shared/context-room.ts`, which says why, with the leaders' practice and its sources:
the newest results whole, older ones as a short preview and the handle that reads them back,
counted in the provider's own tokens, cleared in batches that pay for the cache miss, and held, so
every later request starts with the one before it. Both read their numbers from
`model-call-policy.json` (`context_room`) and are held to the same cases
(`fixtures/context-room-cases.json`): this one by
`agent-langgraph-agui/tests/test_context_room_cases.py`, that one by
`shared/tests/context-room-cases.test.ts`.

LENGTHS ARE JAVASCRIPT'S. Wherever the TypeScript counts `.length`, this counts UTF-16 code units
(`_units`), so a result with an emoji or CJK in it comes to the same count, the same plan and the
same preview in both; a preview is cut on a UTF-16 boundary and never inside a surrogate pair.

A held room is the same plain JSON as the TypeScript's `HeldRoom`:
`{"v": 1, "cleared": [{"callId", "note"}], "leftOut": [...], "last": {"chars", "tokens"},
"level": {"turn", "stage", "trigger", "accepted"}}`. A room entry is a dict:
`{"kind": "result", "callId", "tool", "text", "images"?, "failed"?, "args"?}` or
`{"kind": "other", "chars", "images"?, "callIds"?, "fromPerson"?, "id"?}`.
"""

from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass, replace
from typing import Any, Literal, TypedDict

from context_window import WINDOW_RESERVE_TOKENS, clear_trigger_for, context_window_of
from model_call_policy import CONTEXT_ROOM, compact_points, room_rule_of, rule_window

# shared/recall-earlier-results.ts and shared/tool-search.ts.
RECALL_EARLIER_RESULTS = "recall_earlier_results"
SEARCH_TOOLS = "search_tools"
TOOLS_FOUND_LINE = "Tools found:"

# About what a provider charges for a picture: Anthropic's estimate for a 1,092-pixel square.
IMAGE_TOKENS = 1_600

READ_RESULT_PART = "read_result_part"
SUBAGENT_TOOL = "run_subagent"

# Steps never left out, and results the provider's own clearing never clears (see the TypeScript).
# The tools that read a guide or a skill's instructions: kept whole like an answer (see the TypeScript).
GUIDE_READS: tuple[str, ...] = (
    "read_ui_guide",
    "read_skill",
    "copilotkit_read_skill_file",
)
NEVER_CLEARED: tuple[str, ...] = (
    SEARCH_TOOLS,
    SUBAGENT_TOOL,
    "message_bot",
    "ask_person",
    *GUIDE_READS,
)
# Answers the room clears last: what costs a run or the person's time to get again.
KEPT_WHOLE: tuple[str, ...] = tuple(
    tool for tool in NEVER_CLEARED if tool != SEARCH_TOOLS
)

# JavaScript's line terminators, where its multiline `^` and `$` match.
_JS_LINE_END = "\n\r" + chr(0x2028) + chr(0x2029)
# The heading a read-back names each result it read back by: `Result of <tool> (call_id "<id>"):`,
# a line of its own, as JavaScript's `/^Result of (.+?) \(call_id "([^"]+)"\):$/gm` reads it.
_READ_BACK_HEADING = re.compile(
    f"(?:^|(?<=[{_JS_LINE_END}]))"
    f'Result of ([^{_JS_LINE_END}]+?) \\(call_id "([^"]+)"\\):'
    f"(?=[{_JS_LINE_END}]|\\Z)"
)


def read_back_of(entry: dict[str, Any]) -> list[dict[str, str]]:
    """What a read-back (`recall_earlier_results`) read back, by tool and call id, in order."""
    if entry.get("tool") != RECALL_EARLIER_RESULTS:
        return []
    return [
        {"tool": match.group(1), "callId": match.group(2)}
        for match in _READ_BACK_HEADING.finditer(entry.get("text") or "")
        if match.group(1) and match.group(2)
    ]


def kept_whole(entry: dict[str, Any]) -> bool:
    """Whether a result is cleared last: an answer that costs a run to get again, or a read-back of
    one, which takes its source's place (`keptWhole` in the TypeScript, which says why: DB56)."""
    return entry.get("tool") in KEPT_WHOLE or any(
        source["tool"] in KEPT_WHOLE for source in read_back_of(entry)
    )


# How the room travels over plain AG-UI, so every Bot gets it (see the TypeScript).
CONTEXT_ROOM_PROP = "openbotContextRoom"
CONTEXT_ROOM_EVENT = "openbot.context_room"
CONTEXT_ROOM_CAPABILITY = "openbot.contextRoom"

# The id of the note that says where earlier steps were left out. Never kept in a conversation.
LEFT_OUT_ID = "openbot:context-room:left-out"

# JavaScript's `\s`, which Python's is not: no \x1c-\x1f or \x85, and ﻿.
_JS_SPACE = "\t\n\v\f\r    -     　﻿"
_SPACES = re.compile(f"[{_JS_SPACE}]+")
# JavaScript's `.`, which matches no line terminator.
_JS_DOT = "[^\n\r  ]"

# The words a result kept whole behind the result budget's handle carries, and its handle.
_KEPT_HANDLE = re.compile(r'kept whole under handle "(res_[0-9a-f]{24})"')
# A result that names a `res_` handle: one kept whole behind it, or a read of one.
_RES_HANDLE = re.compile(r"\bres_[0-9a-f]{24}\b")
# The result budget's own note line, kept word for word in a preview.
_KEPT_NOTE = re.compile(
    r'\[OpenBot: this answer is [^\]\n]*kept whole under handle "res_[0-9a-f]{24}"[^\]\n]*\]'
)
_KEPT_FIELD = re.compile(
    f'"openbot_note"[{_JS_SPACE}]*:[{_JS_SPACE}]*("(?:[^"\\\\]|\\\\{_JS_DOT})*")'
)


class Cleared(TypedDict):
    callId: str
    note: str


class HeldRoom(TypedDict, total=False):
    v: int
    cleared: list[Cleared]
    leftOut: list[str]
    last: dict[str, float]
    level: dict[str, Any]


def empty_room() -> dict[str, Any]:
    return {"v": 1, "cleared": []}


@dataclass(frozen=True)
class RoomRule:
    """The rule one request is made room in by (`RoomRule` in the TypeScript)."""

    trigger: float
    low: float
    keep: int
    keep_tokens: int
    clear_at_least: float
    preview_chars: int
    chars_per_token: float
    hold_boundary: bool
    # Whether the room clears results itself: not where the provider clears them on its side.
    clear_results: bool = True
    # Whether the Bot is offered `recall_earlier_results`, so a note says how to read it back.
    recall: bool = True
    # The room old steps (every result cleared) may take, in tokens, before the oldest are left out
    # whole, down to `low_share` of it.
    old_steps: float = 25_000
    # The share of a room it is brought down to once passed: the table's `low_share`.
    low_share: float = 0.6
    # Where the provider clears results itself (`clear_results` False), the count past which the
    # room clears them here after all, on this request (`native_ceiling`). The trigger elsewhere.
    ceiling: float = 0
    # Where the provider clears results itself, the least it clears at once.
    native_least: float = 0
    # Whether a helper's, another Bot's or the person's answer given in the turn under way is kept
    # whole whatever the count. False only on a harder try after a refusal (see the TypeScript).
    keeps_turn_answers: bool = True
    # The kind of rule the route keeps its history by: "clear" or "cut_once" (`roomRuleFor`).
    kind: str = "clear"
    # Where the rule is "cut_once": how each result is cut once, as it arrives (`cut_result`).
    cut: dict[str, Any] | None = None
    # Where the rule is "cut_once" or "compact": where the compaction runs, and the window.
    compact_at: float | None = None
    window: float | None = None
    # Where the rule is "compact" (Claude Code's): the newest tokens a compaction keeps word for word.
    keep_recent: int | None = None
    # Where the rule is "compact": the count no request may pass, near the model's own window.
    hard_cap: float | None = None
    # The rule's name in `room_rules` and the route it was picked for, where picked by route.
    name: str | None = None
    route: str | None = None


def room_rule_for(
    route: dict[str, Any] | None = None,
    model: str | None = None,
    window: Any = None,
    price_cliff_tokens: Any = None,
    native: Literal["clearing", "compaction"] | None = None,
    table: dict[str, Any] | None = None,
) -> RoomRule:
    """The one place a route's rule is picked, for every engine (`roomRuleFor` in the TypeScript,
    which says why): "clear" past the trigger of `context_window.py`, as before; "cut_once" on the
    OpenAI routes, Codex's rule; "compact" on the Claude routes, Claude Code's rule: nothing
    cleared below the hard cap, the gateway compacting at `compact_at`."""
    policy = room_rule_of(route)
    if policy["kind"] == "compact":
        tokens, compact_at, hard_cap = compact_points(policy, model, context_window_of(window))
        return replace(
            room_rule(compact_at, table),
            recall=policy["read_back"],
            kind="compact",
            chars_per_token=policy["chars_per_token"],
            compact_at=compact_at,
            window=tokens,
            keep_recent=policy.get("keep_recent_tokens"),
            hard_cap=hard_cap,
            name=policy["name"],
            route=(route or {}).get("id"),
        )
    if policy["kind"] != "cut_once":
        cleared = room_rule(clear_trigger_for(window, price_cliff_tokens), table, native)
        return (
            replace(cleared, name=policy["name"], route=(route or {}).get("id"))
            if route
            else cleared
        )
    listed = context_window_of(window)
    tokens = rule_window(policy, model)
    if listed is not None:
        tokens = min(tokens, listed)
    cap = math.floor(tokens * policy["hard_cap_share"])
    return replace(
        room_rule(cap, table),
        recall=policy["read_back"],
        kind="cut_once",
        cut=policy["result_cut"],
        compact_at=math.floor(tokens * policy["compact_at_share"]),
        window=tokens,
        name=policy["name"],
        route=(route or {}).get("id"),
    )


# How much of a request old steps may take as their calls and notes, in tokens, before the oldest
# are left out whole: about two hundred steps (see the TypeScript).
OLD_STEPS_TOKENS = 25_000

# About how long the provider's own placeholder for a result it cleared is, in characters.
PROVIDER_PLACEHOLDER_CHARS = 100


def room_rule(
    trigger: float,
    table: dict[str, Any] | None = None,
    native: Literal["clearing", "compaction"] | None = None,
) -> RoomRule:
    """The rule past `trigger`, with the table's numbers; `native` where the provider makes room
    itself."""
    table = CONTEXT_ROOM if table is None else table
    return RoomRule(
        trigger=trigger,
        low=math.floor(trigger * table["low_share"]),
        keep=table["keep_recent_results"],
        # Never more than half the room between the trigger and the low mark (see the TypeScript).
        keep_tokens=min(
            table["keep_recent_tokens"],
            math.floor(trigger * (1 - table["low_share"]) / 2),
        ),
        # A whole band, as Anthropic's own clearing is told (see the TypeScript: candidate 2).
        clear_at_least=native_clear_at_least(trigger, table),
        preview_chars=table["preview_chars"],
        chars_per_token=table["chars_per_token_fallback"],
        hold_boundary=table["hold_boundary"],
        clear_results=native != "clearing",
        recall=True,
        old_steps=OLD_STEPS_TOKENS,
        low_share=table["low_share"],
        # Where a clearing can't free a whole band yet, the request may grow to this first.
        ceiling=native_ceiling(trigger, table),
        native_least=(
            native_clear_at_least(trigger, table) if native == "clearing" else 0
        ),
    )


def native_ceiling(trigger: float, table: dict[str, Any] | None = None) -> int:
    """Where the provider clears results itself, the count past which it evidently did not, and
    the room clears them on that request: the trigger plus one `clear_at_least`, never more than
    half of what the trigger keeps free below the window (`nativeCeiling` in the TypeScript, which
    says why)."""
    table = CONTEXT_ROOM if table is None else table
    return math.floor(
        trigger + min(native_clear_at_least(trigger, table), WINDOW_RESERVE_TOKENS // 2)
    )


def harder_rule(
    trigger: float, stage: int, table: dict[str, Any] | None = None
) -> RoomRule:
    """Each try after the provider still refused a request as too long, cleared harder: fewer
    results kept, down to none, any size of clearing, the boundary let go of.
    `stage` 1 to 3."""
    base = room_rule(trigger, table)
    if stage <= 0:
        return base
    keep = (3, 1, 0)[min(stage, 3) - 1]
    keep_tokens = math.floor(base.keep_tokens * (0.75, 0.25, 0)[min(stage, 3) - 1])
    # Any amount: after a refusal the request must fit, and the turn's later steps too.
    clear_at_least = 0
    return replace(
        base,
        keep=keep,
        keep_tokens=keep_tokens,
        clear_at_least=clear_at_least,
        hold_boundary=False,
        keeps_turn_answers=False,
    )


def _units(text: str) -> int:
    """`text.length` in JavaScript: UTF-16 code units."""
    return len(text.encode("utf-16-le", "surrogatepass")) // 2


def _squeezed(text: str) -> str:
    return _SPACES.sub(" ", text).strip(" ")


def _head_of(text: str, length: int) -> str:
    """`text` cut at `length` UTF-16 units, never inside a surrogate pair."""
    units = text.encode("utf-16-le", "surrogatepass")
    if len(units) // 2 <= length:
        return text
    code = (
        int.from_bytes(units[2 * (length - 1) : 2 * length], "little")
        if length > 0
        else 0
    )
    cut = length - 1 if 0xD800 <= code <= 0xDBFF else length
    return units[: 2 * max(cut, 0)].decode("utf-16-le", "surrogatepass")


def _kept_note_of(text: str) -> str | None:
    """The result budget's note line in a result kept whole behind its handle, as it is written."""
    line = _KEPT_NOTE.search(text)
    if line:
        return line.group(0)
    # A JSON result carries the note in its "openbot_note" field.
    field = _KEPT_FIELD.search(text)
    if not field:
        return None
    try:
        note = json.loads(field.group(1))
    except ValueError:
        return None
    return note if isinstance(note, str) and _KEPT_HANDLE.search(note) else None


# A call that failed stays failed, whatever is cleared (`failureOf` in the TypeScript, which says
# why: NX-11, and how the leaders keep failures through every cut).
_FAILED_OPENINGS = (
    "The vendor reported an error:",
    "That tool could not be called",
    "That host operation could not be completed",
)
_RUNTIME_ERROR = re.compile(r"^Error: ")
_TOOL_USE_ERROR = re.compile(r"^<tool_use_error>")
_FAILURE_JSON_CHARS = 20_000
_FAILURE_WINDOW_CHARS = 4_000
_FAILED_SAID_CHARS = 160
_FAILED_ARGS = 4
_FAILED_ARG_CHARS = 80
_MAX_SAFE_INTEGER = 2**53 - 1
_STATUS_FIELD = re.compile(
    r'"(?:code|status|statusCode|status_code)"[ \t\r\n]*:[ \t\r\n]*"?([45][0-9][0-9])(?![0-9])',
    re.ASCII,
)
_STATUS_WORDS = re.compile(
    r"\b(?:HTTP(?:/[0-9.]+)?|status(?: code)?:?)[ \t]+([45][0-9][0-9])(?![0-9])",
    re.ASCII | re.IGNORECASE,
)
_NOT_FOUND_WORDS = re.compile(
    r"(?<![A-Za-z0-9])(?:not[_ ]found|does not exist|doesn't exist|no such|could not find)"
    r"(?![A-Za-z0-9])",
    re.ASCII | re.IGNORECASE,
)
_REFUSED_WORDS = re.compile(
    r"(?<![A-Za-z0-9])(?:unauthori[sz]ed|forbidden|permission[_ ]denied|access denied)"
    r"(?![A-Za-z0-9])",
    re.ASCII | re.IGNORECASE,
)
_MESSAGE_FIELD = re.compile(
    '"(?:message|error_description|detail)"[ \\t\\r\\n]*:[ \\t\\r\\n]*'
    f'("(?:[^"\\\\]|\\\\{_JS_DOT})*")'
)
_LEADING_SPACE = re.compile(r"^[ \t\r\n]+")


def _no_constants(name: str) -> Any:
    """JavaScript's `JSON.parse` takes no NaN or Infinity, so neither does this."""
    raise ValueError(name)


def _json_parse(text: str) -> Any:
    """`JSON.parse` in JavaScript: raises ValueError where it throws."""
    return json.loads(text, parse_constant=_no_constants)


def _flagged_json(body: str) -> dict[str, Any] | None:
    """A JSON answer flagged failed at its top, or None (`flaggedJson` in the TypeScript)."""
    if not body.startswith("{") or _units(body) > _FAILURE_JSON_CHARS:
        return None
    try:
        top = _json_parse(body)
    except (ValueError, RecursionError):
        return None
    if not isinstance(top, dict):
        return None
    flagged = (
        top.get("isError") is True
        or top.get("is_error") is True
        or top.get("error") is True
        or top.get("successful") is False
        or top.get("success") is False
        or top.get("ok") is False
        or top.get("status") == "error"
        or top.get("status") == "failed"
    )
    return top if flagged else None


def _said_in_json(top: dict[str, Any]) -> str | None:
    error = top.get("error")
    content = top.get("content")
    first = content[0] if isinstance(content, list) and content else None
    candidates = [
        top.get("message"),
        error if isinstance(error, str) else None,
        error.get("message") if isinstance(error, dict) else None,
        content if isinstance(content, str) else None,
        first.get("text") if isinstance(first, dict) else None,
    ]
    for said in candidates:
        if isinstance(said, str) and _squeezed(said) != "":
            return said
    return None


def failure_of(entry: dict[str, Any]) -> str | None:
    """Whether a result is a call that failed, and if so its outcome as its note keeps it
    (`failureOf` in the TypeScript)."""
    text = _LEADING_SPACE.sub("", entry["text"], count=1)
    body = _LEADING_SPACE.sub("", _RUNTIME_ERROR.sub("", text, count=1), count=1)
    flagged = _flagged_json(body)
    failed = (
        entry.get("failed") is True
        or bool(_RUNTIME_ERROR.search(text))
        or any(body.startswith(opening) for opening in _FAILED_OPENINGS)
        or bool(_TOOL_USE_ERROR.search(body))
        or flagged is not None
    )
    if not failed:
        return None
    window = _head_of(body, _FAILURE_WINDOW_CHARS)
    found = _STATUS_FIELD.search(window) or _STATUS_WORDS.search(window)
    code = found.group(1) if found else None
    if code == "404":
        kind = "not found"
    elif code in ("401", "403"):
        kind = "refused"
    elif code:
        kind = "failed"
    elif _NOT_FOUND_WORDS.search(window):
        kind = "not found"
    elif _REFUSED_WORDS.search(window):
        kind = "refused"
    else:
        kind = "failed"
    status = f"{kind} ({code})" if code else kind
    said = _said_in_json(flagged) if flagged is not None else None
    if said is None:
        field = _MESSAGE_FIELD.search(window)
        if field:
            try:
                value = _json_parse(field.group(1))
            except ValueError:
                value = None
            if isinstance(value, str) and _squeezed(value):
                said = value
    if said is None:
        said = _TOOL_USE_ERROR.sub("", body, count=1).split("\n", 1)[0]
    flat = _squeezed(said)
    head = _head_of(flat, _FAILED_SAID_CHARS)
    words = re.sub(r"\.+\Z", "", f"{head}…" if _units(head) < _units(flat) else head)
    # In quotes: what an app said is its words, never OpenBot's (see the TypeScript).
    return f'{status}: "{words}"' if words else status


def key_args_of(args: Any) -> str:
    """A call's key arguments as a failed call's note names them (`keyArgsOf` in the TypeScript)."""
    value = args
    if isinstance(value, str):
        if _units(value) > _FAILURE_JSON_CHARS:
            return ""
        try:
            value = _json_parse(value)
        except (ValueError, RecursionError):
            return ""
    if not isinstance(value, dict):
        return ""
    shown: list[str] = []
    for key, field in value.items():
        if len(shown) >= _FAILED_ARGS:
            break
        if not isinstance(key, str) or re.fullmatch(r"[0-9]+", key, re.ASCII):
            continue
        if isinstance(field, str):
            flat = _squeezed(field)
            if not flat:
                continue
            head = _head_of(flat, _FAILED_ARG_CHARS)
            more = "…" if _units(head) < _units(flat) else ""
            shown.append(f'{key} "{head}{more}"')
        elif isinstance(field, bool):
            shown.append(f"{key} {'true' if field else 'false'}")
        elif isinstance(field, int) and abs(field) <= _MAX_SAFE_INTEGER:
            shown.append(f"{key} {field}")
        elif (
            isinstance(field, float)
            and field.is_integer()
            and abs(field) <= _MAX_SAFE_INTEGER
        ):
            shown.append(f"{key} {int(field)}")
    return ", ".join(shown)


def preview_note(
    entry: dict[str, Any],
    preview_chars: int | None = None,
    recall: bool = True,
) -> str:
    """What a cleared result says in its place: its tool, its first characters, how long it was,
    and how to read it whole in one step. Where the result is already kept whole behind a `res_`
    handle, that handle's own note is kept word for word. Where the Bot is offered no way to read
    it back (`recall` false), the note says nothing of one.
    """
    preview_chars = (
        CONTEXT_ROOM["preview_chars"] if preview_chars is None else preview_chars
    )
    text = entry["text"]
    call_id = entry["callId"]
    first = text.split("\n", 1)[0]
    found = (
        first
        if entry["tool"] in NEVER_CLEARED and first.startswith(TOOLS_FOUND_LINE)
        else None
    )
    body = text[len(first) :] if found else text
    kept = _kept_note_of(body)
    flat = _squeezed(body.replace(kept, "", 1) if kept else body)
    head = _head_of(flat, preview_chars)
    more = "…" if _units(head) < _units(flat) else ""
    tool = entry["tool"] or "a tool"
    # A read-back's note names what it read back (see the TypeScript).
    sources = list(dict.fromkeys(source["callId"] for source in read_back_of(entry)))
    if len(sources) > 1:
        handle = (
            "each call_id of "
            + ", ".join(f'"{source}"' for source in sources)
            + " to read them whole."
        )
    else:
        handle = f'call_id "{sources[0] if sources else call_id}" to read it whole.'
    if kept:
        how = f" {kept}"
    elif recall:
        how = f" Call {RECALL_EARLIER_RESULTS} with {handle}"
    else:
        how = ""
    # A call that failed: the note says so first, with what it named (see the TypeScript).
    failure = None if found else failure_of(entry)
    if failure:
        args = key_args_of(entry.get("args"))
        call = f"{tool}({args})" if args else tool
        cleared = f"cleared to make room. Failed: {call} → {failure}. It began"
    else:
        cleared = "cleared to make room"
    note = (
        f"[Earlier result of {tool}, {_units(text):,} characters, {cleared}: "
        f'"{head}{more}"{how}]'
    )
    return f"{found}\n{note}" if found else note


def left_out_note(steps: int, recall: bool = True) -> str:
    """What stands, right after the person's latest message, where earlier steps were left out."""
    how = (
        f" Call {RECALL_EARLIER_RESULTS} with a few words to read any of their results back."
        if recall
        else ""
    )
    return (
        f"[{steps} earlier steps of this task, each a tool call and its result, were left out here "
        f"to make room in the conversation. They were done: do not do them again.{how}]"
    )


def is_room_note(text: str) -> bool:
    """Whether a result's words are already a room's note."""
    return text.startswith(
        ("[Earlier result of ", "[This result was cleared to make room")
    ) or (text.startswith(TOOLS_FOUND_LINE) and "\n[Earlier result of " in text)


def sent_chars(text: str) -> int:
    """A text as a request sends it, as a JSON string: `JSON.stringify(text).length` in JavaScript."""
    return _units(json.dumps(text, ensure_ascii=False))


def _entry_chars(entry: dict[str, Any], note: str | None) -> float:
    # A picture, in the characters its tokens come to, so it counts as a picture does.
    pictures = (
        (entry.get("images") or 0)
        * IMAGE_TOKENS
        * CONTEXT_ROOM["chars_per_token_fallback"]
    )
    if entry["kind"] == "other":
        return entry["chars"] + pictures
    return (
        sent_chars(note) if note is not None else sent_chars(entry["text"]) + pictures
    )


@dataclass(frozen=True)
class RoomPlan:
    """What one request comes to, and how it was counted (`RoomPlan` in the TypeScript)."""

    notes: dict[str, str]
    added: list[Cleared]
    left_out: set[str]
    left_out_added: list[str]
    left_out_steps: int
    tokens: float
    counted: Literal["usage", "estimate"]
    chars: float
    # A clearing that freed less than a band because the latest two steps' results stay whole
    # (`floorForced` in the TypeScript): the one case a short clearing is allowed.
    floor_forced: bool = False


@dataclass
class _Step:
    at: int
    id: str
    calls: list[str]


def _is_continuation(byte: int) -> bool:
    return (byte & 0xC0) == 0x80


def _cut_marker_in(text: str, cut: dict[str, Any]) -> bool:
    before, after = cut["marker"].split("{n}", 1)
    at = text.find(before)
    if at < 0:
        return False
    digits = re.match(r"[0-9]+", text[at + len(before) :])
    return digits is not None and text.startswith(after, at + len(before) + len(digits.group(0)))


_CUT_SLACK_BYTES = 2_048


def cut_note(handle: str, tool: str) -> str:
    """What a cut result says where its middle was: its handle and the tools that read it
    (`cutNote` in the TypeScript)."""
    name = tool or "a tool"
    return (
        f"[OpenBot: the middle of this result of {name} was cut to fit. It is kept whole under"
        f' handle "{handle}": search it with {RECALL_EARLIER_RESULTS} {{"handle": "{handle}",'
        f' "search": "words to find"}}, or read a range of lines or a part with {READ_RESULT_PART}'
        f' {{"handle": "{handle}", "lines": "120-260"}}.]'
    )


def cut_result(text: str, cut: dict[str, Any], note: str | None = None) -> str:
    """A result cut once, as it arrives, on a "cut_once" route: Codex's own cut, byte for byte,
    with OpenBot's note naming where the whole is kept, where there is one (`cutResult` in the
    TypeScript, which says why)."""
    max_bytes = math.floor(cut["limit"] * cut["allowance"]) * cut["bytes_per_token"]
    # As JavaScript's TextEncoder: a lone surrogate is sent as U+FFFD.
    data = (
        text.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "replace").encode("utf-8")
    )
    if len(data) <= max_bytes:
        return text
    if len(data) <= max_bytes + _CUT_SLACK_BYTES and _cut_marker_in(text, cut):
        return text
    left = max_bytes // 2
    right = max_bytes - left
    start = left
    while start > 0 and _is_continuation(data[start]):
        start -= 1
    end = len(data) - right
    while end < len(data) and _is_continuation(data[end]):
        end += 1
    removed = math.ceil((len(data) - max_bytes) / cut["bytes_per_token"])
    marker = cut["marker"].replace("{n}", str(removed))
    if note:
        marker = f"{marker}\n{note}\n"
    return (
        data[:start].decode("utf-8", "replace") + marker + data[end:].decode("utf-8", "replace")
    )


def plan_room(
    entries: list[dict[str, Any]],
    held: dict[str, Any] | None,
    rule: RoomRule,
    extra_chars: float = 0,
    cut_note_for: Any = None,
) -> RoomPlan:
    """What one request sends: everything already cleared or left out, as before, and past the
    trigger, one batch, down to `low`, if it frees `clear_at_least` (`planRoom` in the TypeScript,
    which says which results and steps may go). On a "cut_once" route every result is counted and
    sent cut (`cut_result`), in its note's place where nothing else was put there; `cut_note_for`
    gives the note naming where the whole is kept, where the caller keeps it."""
    cut = rule.cut
    if not cut:
        return _plan_cleared(entries, held, rule, extra_chars)
    cuts: dict[str, str] = {}
    sent: list[dict[str, Any]] = []
    for entry in entries:
        if entry.get("kind") == "result":
            whole = entry.get("text") or ""
            text = cut_result(whole, cut)
            note = cut_note_for(entry) if cut_note_for and text != whole else None
            if note:
                text = cut_result(whole, cut, note)
            if text != (entry.get("text") or ""):
                cuts[entry["callId"]] = text
                entry = {**entry, "text": text}
        sent.append(entry)
    plan = _plan_cleared(sent, held, rule, extra_chars)
    if not cuts:
        return plan
    notes = dict(plan.notes)
    for call_id, text in cuts.items():
        if call_id not in notes and call_id not in plan.left_out:
            notes[call_id] = text
    return replace(plan, notes=notes)


def _plan_cleared(
    entries: list[dict[str, Any]],
    held: dict[str, Any] | None,
    rule: RoomRule,
    extra_chars: float = 0,
) -> RoomPlan:
    before = {
        each["callId"]: each["note"] for each in (held or {}).get("cleared") or []
    }
    left_out_before = set((held or {}).get("leftOut") or [])
    notes: dict[str, str] = {}
    left_out: set[str] = set()
    result_at: dict[str, int] = {}
    steps: list[_Step] = []
    for at, entry in enumerate(entries):
        if entry["kind"] == "result":
            result_at[entry["callId"]] = at
        elif entry.get("callIds"):
            calls = list(entry["callIds"])
            steps.append(_Step(at, calls[0] if calls[0] is not None else "", calls))
    latest = steps[-1] if steps else None
    # The boundary: the last place anything was cleared or left out. Nothing before it changes.
    boundary = -1
    left_out_steps = 0
    for step in steps:
        if step is latest or step.id not in left_out_before:
            continue
        left_out_steps += 1
        boundary = max(boundary, step.at)
        for call in step.calls:
            left_out.add(call)
            boundary = max(boundary, result_at.get(call, -1))
    chars: float = extra_chars + (
        sent_chars(left_out_note(left_out_steps, rule.recall))
        if left_out_steps > 0
        else 0
    )
    results: list[int] = []
    for at, entry in enumerate(entries):
        if entry["kind"] == "result":
            if entry["callId"] in left_out:
                continue
            results.append(at)
            note = before.get(entry["callId"])
            if note is not None:
                notes[entry["callId"]] = note
                boundary = max(boundary, at)
            chars += _entry_chars(entry, note)
            continue
        if entry.get("callIds") and all(call in left_out for call in entry["callIds"]):
            continue
        chars += _entry_chars(entry, None)
    last = (held or {}).get("last")
    usage = bool(last) and last["tokens"] > 0
    # Characters a token for what changed since the provider's last count: the table's, or fewer
    # where the provider's counts, step to step, say the text packs denser (see the TypeScript).
    rate = (last or {}).get("rate")
    # On a rule that compacts, the conversation's own measured rate both ways, else the provider's
    # documented ratio: no floor that overcounts (see the TypeScript, the live check of 12 Dec 2026).
    if rule.kind == "compact":
        cpt = max(1.0, rate) if rate is not None else rule.chars_per_token
    else:
        cpt = (
            max(1.0, min(rule.chars_per_token, rate))
            if rate is not None
            else rule.chars_per_token
        )
    counted: Literal["usage", "estimate"] = "usage" if usage else "estimate"
    tokens = last["tokens"] + (chars - last["chars"]) / cpt if usage else chars / cpt
    unchanged = RoomPlan(
        notes=notes,
        added=[],
        left_out=left_out,
        left_out_added=[],
        left_out_steps=left_out_steps,
        tokens=tokens,
        counted=counted,
        chars=chars,
    )
    # On a Claude Code route ("compact") the gateway compacts past the trigger, so the room makes
    # room only where the provider still counted a request past it, or past the hard cap (see the
    # TypeScript, EA56).
    if rule.kind == "compact" and rule.hard_cap is not None:
        if not ((last["tokens"] if usage else 0) >= rule.trigger or tokens > rule.hard_cap):
            return unchanged
    elif tokens <= rule.trigger:
        return unchanged
    latest_calls = set(latest.calls if latest else [])
    # The latest two steps' results stay whole, by count (PX-57, candidate 3), the step before the
    # latest only while what nothing clears leaves a band under the ceiling (EA56); a harder try
    # after a refusal keeps only the latest step (see the TypeScript).
    turn_from = -1
    for at, entry in enumerate(entries):
        if entry["kind"] == "other" and entry.get("fromPerson") is True:
            turn_from = at
    two_steps = {call for step in steps[-2:] for call in step.calls}
    # What one batch could take: every older result (cleared, or left out with its step) and the
    # calls of the older steps whose results all go; not this turn's answers (see the TypeScript).
    clearable = 0.0
    holding: set[str] = set()
    for at in results:
        entry = entries[at]
        if entry["kind"] != "result" or entry["callId"] in two_steps:
            continue
        if kept_whole(entry) and at > turn_from:
            holding.add(entry["callId"])
            continue
        clearable += _entry_chars(entry, notes.get(entry["callId"]))
    for step in steps[:-2]:
        if not any(call in holding for call in step.calls):
            clearable += _entry_chars(entries[step.at], None)
    keeps_two = rule.keeps_turn_answers and tokens - clearable / cpt <= rule.ceiling
    recent_calls = two_steps if keeps_two else latest_calls

    # Where the provider clears results itself, past the ceiling it evidently did not: the room
    # clears them on this request (`native_ceiling`). Counted by characters alone, what the provider
    # will clear is worked out as it clears (see the TypeScript).
    def provider_clears() -> float:
        if rule.clear_results or counted == "usage":
            return 0
        newest = set(
            results[max(0, len(results) - max(rule.keep, len(latest_calls))) :]
        )
        free = 0.0
        for at in results:
            entry = entries[at]
            if at in newest or entry["kind"] != "result":
                continue
            if entry["tool"] in NEVER_CLEARED or entry["callId"] in notes:
                continue
            free += max(0, _entry_chars(entry, None) - PROVIDER_PLACEHOLDER_CHARS)
        free /= cpt
        if free < rule.native_least:
            return 0
        return min(free, max(rule.native_least, tokens - rule.trigger))

    clear_results = rule.clear_results or tokens - provider_clears() > rule.ceiling

    kept: set[int] = set()
    if not clear_results:
        # The provider's own clearing counts what it keeps.
        kept.update(results[max(0, len(results) - rule.keep) :])
    else:
        # Newest first, by size, up to the budget (see the TypeScript).
        budget = rule.keep_tokens * rule.chars_per_token
        used = 0.0
        for at in reversed(results):
            entry = entries[at]
            if kept_whole(entry):
                continue
            size = _entry_chars(entry, None)
            if used + size > budget and (kept or budget <= 0):
                break
            kept.add(at)
            used += size
    kept.update(at for at in results if entries[at]["callId"] in recent_calls)

    # First what reads again at no cost, wherever it is, then the oldest after the boundary (see
    # the TypeScript).
    def reads_again(at: int) -> bool:
        return bool(_RES_HANDLE.search(entries[at]["text"]))

    def open_(at: int) -> bool:
        return not rule.hold_boundary or at > boundary or reads_again(at)

    order = [at for at in results if reads_again(at)] + [
        at for at in results if not reads_again(at)
    ]

    # 1. The oldest results after the boundary, as their notes.
    added: list[Cleared] = []
    new_notes: dict[str, str] = {}
    # What the provider no longer reads, and what the room no longer counts: the same, but where
    # the provider clears results itself (it reads a placeholder where the room counts the result).
    freed = 0.0
    freed_own = 0.0

    def over() -> bool:
        return tokens - freed / cpt > rule.low

    for at in order:
        if not clear_results or not over():
            break
        if not open_(at) or at in kept:
            continue
        entry = entries[at]
        if entry["callId"] in notes:
            continue
        if is_room_note(entry["text"]) or kept_whole(entry):
            continue
        note = preview_note(entry, rule.preview_chars, rule.recall)
        gain = _entry_chars(entry, None) - sent_chars(note)
        if gain <= 0:
            continue
        added.append({"callId": entry["callId"], "note": note})
        new_notes[entry["callId"]] = note
        freed += gain
        freed_own += gain

    # Past the ceiling with less than a band freed: the newest results kept whole go too, oldest
    # first, never the newest or the latest step's (see the TypeScript).
    must_fit = clear_results and tokens > rule.ceiling
    newest_result = results[-1] if results else None
    for at in results:
        if not must_fit or not over() or freed / cpt >= rule.clear_at_least:
            break
        if at not in kept or at == newest_result:
            continue
        entry = entries[at]
        if entry["kind"] != "result" or entry["callId"] in recent_calls:
            continue
        if entry["callId"] in notes or entry["callId"] in new_notes:
            continue
        if is_room_note(entry["text"]):
            continue
        note = preview_note(entry, rule.preview_chars, rule.recall)
        gain = _entry_chars(entry, None) - sent_chars(note)
        if gain <= 0:
            continue
        added.append({"callId": entry["callId"], "note": note})
        new_notes[entry["callId"]] = note
        kept.discard(at)
        freed += gain
        freed_own += gain

    # 2. Still over, and old steps' calls and notes alone fill the room, or clearing results alone
    # frees less than a band: the oldest steps left out whole, in the same batch, down to the low
    # mark (FOUND ON CANDIDATE 3, PX-51; see the TypeScript).
    left_out_added: list[str] = []
    newly_left_out: set[str] = set()
    short_of_band = clear_results and freed / cpt < rule.clear_at_least
    if over():
        old: list[tuple[_Step, float, float]] = []
        failed_old: list[tuple[_Step, float, float]] = []
        for step in steps:
            # Not held to the boundary (see the TypeScript).
            if step is latest or step.id in left_out_before:
                continue
            answers = [result_at.get(call) for call in step.calls]

            def eligible(at: int | None) -> bool:
                if at is None:
                    return True
                entry = entries[at]
                if entry["kind"] != "result" or at in kept:
                    return False
                if entry["tool"] in NEVER_CLEARED or kept_whole(entry):
                    return False
                # The provider cleared every result older than the newest it keeps.
                if not clear_results:
                    return True
                return (
                    entry["callId"] in notes
                    or entry["callId"] in new_notes
                    or _units(entry["text"])
                    <= _units(preview_note(entry, rule.preview_chars, rule.recall))
                )

            if not all(eligible(at) for at in answers):
                continue
            own = _entry_chars(entries[step.at], None)
            gain = own
            own_gain = own
            for at in answers:
                if at is None:
                    continue
                entry = entries[at]
                note = notes.get(entry["callId"])
                if note is None:
                    note = new_notes.get(entry["callId"])
                counted_chars = _entry_chars(entry, note)
                own_gain += counted_chars
                gain += (
                    counted_chars
                    if clear_results
                    else min(counted_chars, PROVIDER_PLACEHOLDER_CHARS)
                )
            failed = any(
                at is not None
                and entries[at]["kind"] == "result"
                and failure_of(entries[at]) is not None
                for at in answers
            )
            (failed_old if failed else old).append((step, gain, own_gain))
        # A step whose call failed goes last (see the TypeScript).
        old.extend(failed_old)
        total = sum(gain for _, gain, _ in old) / cpt
        # Once they pass their room, down to a share of it; or, where clearing results alone is
        # short of a band, down to the low mark: rarely, and in one go.
        passed = total > rule.old_steps
        if passed or short_of_band:
            for step, gain, own_gain in old:
                for_room = passed and total > rule.old_steps * rule.low_share
                if not for_room and not (short_of_band and over()):
                    break
                # The note that says steps were left out comes with the first.
                note = (
                    sent_chars(left_out_note(1, rule.recall))
                    if left_out_steps + len(left_out_added) == 0
                    else 0
                )
                left_out_added.append(step.id)
                newly_left_out.update(step.calls)
                freed += gain - note
                freed_own += own_gain - note
                total -= gain / cpt

    # 3. Past the ceiling and still over with nothing else left: a helper's, another Bot's or the
    # person's answer from an earlier turn goes last; never one given in the turn under way, unless
    # a provider already refused the turn (FOUND ON CANDIDATE 3, EA56; see the TypeScript).
    turn_start = -1
    for at, entry in enumerate(entries):
        if entry["kind"] == "other" and entry.get("fromPerson") is True:
            turn_start = at
    refused = not rule.keeps_turn_answers
    for at in results:
        if not clear_results or not (must_fit or refused) or not over():
            break
        # Past the ceiling, wherever it stands: an earlier turn's answer may sit before the boundary
        # (see the TypeScript).
        if not (open_(at) or must_fit) or at in kept:
            continue
        if not refused and at > turn_start:
            continue
        entry = entries[at]
        if entry["callId"] in notes or entry["callId"] in new_notes:
            continue
        if not kept_whole(entry):
            continue
        note = preview_note(entry, rule.preview_chars, rule.recall)
        gain = _entry_chars(entry, None) - sent_chars(note)
        if gain <= 0:
            continue
        added.append({"callId": entry["callId"], "note": note})
        new_notes[entry["callId"]] = note
        freed += gain
        freed_own += gain
    if (not added and not left_out_added) or (
        freed / cpt < rule.clear_at_least and not must_fit
    ):
        return unchanged
    notes.update(new_notes)
    for call in newly_left_out:
        left_out.add(call)
        notes.pop(call, None)
    return RoomPlan(
        notes=notes,
        added=[each for each in added if each["callId"] not in newly_left_out],
        left_out=left_out,
        left_out_added=left_out_added,
        left_out_steps=left_out_steps + len(left_out_added),
        tokens=tokens - freed / cpt,
        counted=counted,
        chars=chars - freed_own,
        floor_forced=keeps_two and freed / cpt < rule.clear_at_least,
    )


def held_after(held: dict[str, Any] | None, plan: RoomPlan) -> dict[str, Any]:
    """The room a thread keeps after this request: what it cleared and left out added, in order."""
    base = held if held is not None else empty_room()
    if not plan.added and not plan.left_out_added:
        return base
    room = {**base, "cleared": [*base["cleared"], *plan.added]}
    if plan.left_out_added or base.get("leftOut") is not None:
        room["leftOut"] = [*(base.get("leftOut") or []), *plan.left_out_added]
    return room


def _js_round(value: float) -> int:
    """`Math.round`: halves go up, not to the even neighbour."""
    return math.floor(value + 0.5)


# The fewest characters added between two counts that measure the text's density (see the TypeScript).
MEASURED_CHARS = 2_000


def with_count(
    held: dict[str, Any] | None, chars: float, tokens: float | None
) -> dict[str, Any]:
    """The room after the provider counted the request: `tokens` its input, cached included, and
    `chars` what the room counted in it. A count of nothing changes nothing."""
    base = held if held is not None else empty_room()
    if not tokens or tokens <= 0 or not math.isfinite(tokens):
        return base
    before = base.get("last")
    grew = (
        (chars - before["chars"]) / (tokens - before["tokens"])
        if before
        and chars - before["chars"] >= MEASURED_CHARS
        and tokens > before["tokens"]
        else None
    )
    rate = grew if grew is not None else (before or {}).get("rate")
    last: dict[str, Any] = {"chars": _js_round(chars), "tokens": _js_round(tokens)}
    if rate is not None and math.isfinite(rate) and rate > 0:
        last["rate"] = _js_round(rate * 1000) / 1000
    return {**base, "last": last}


def level_of(
    held: dict[str, Any] | None, turn: str | None, trigger: float
) -> dict[str, float]:
    """Where a step starts after a refusal: the stage and trigger its turn last needed, if the turn
    is the same, never above `trigger`; else stage 0 at `trigger`."""
    level = (held or {}).get("level")
    if not turn or not level or level["turn"] != turn:
        return {"stage": 0, "trigger": trigger, "accepted": 0}
    return {
        "stage": level["stage"],
        "trigger": min(level["trigger"], trigger),
        "accepted": level["accepted"],
    }


def with_level(
    held: dict[str, Any] | None, turn: str | None, level: dict[str, float]
) -> dict[str, Any]:
    """The room with the turn's level kept, or let go of where it is stage 0 with nothing taken."""
    base = {
        key: value for key, value in (held or empty_room()).items() if key != "level"
    }
    if not turn or (level["stage"] <= 0 and level["accepted"] <= 0):
        return base
    return {
        **base,
        "level": {
            "turn": turn,
            "stage": math.floor(level["stage"]),
            "trigger": math.floor(level["trigger"]),
            "accepted": math.floor(level["accepted"]),
        },
    }


def turn_of(entries: list[dict[str, Any]]) -> str | None:
    """The id of the person's latest message in `entries`, the turn a level belongs to."""
    for entry in reversed(entries):
        if entry["kind"] == "other" and entry.get("fromPerson"):
            return entry.get("id")
    return None


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _is_count(value: Any) -> bool:
    return _is_number(value) and math.isfinite(value) and value >= 0


def read_held_room(value: Any) -> dict[str, Any] | None:
    """A room read from outside (a database row, `forwardedProps`, a Bot's event), or None where it
    is not one. Never raises: a room that can't be read is a thread that starts with nothing
    cleared."""
    if not isinstance(value, dict):
        return None
    version = value.get("v")
    if (
        not _is_number(version)
        or version != 1
        or not isinstance(value.get("cleared"), list)
    ):
        return None
    cleared: list[Cleared] = []
    for item in value["cleared"]:
        if (
            not isinstance(item, dict)
            or not isinstance(item.get("callId"), str)
            or not isinstance(item.get("note"), str)
            or not item["callId"]
        ):
            return None
        cleared.append({"callId": item["callId"], "note": item["note"]})
    room: dict[str, Any] = {"v": 1, "cleared": cleared}
    left_out = value.get("leftOut")
    if isinstance(left_out, list):
        if not all(isinstance(each, str) and each for each in left_out):
            return None
        room["leftOut"] = list(left_out)
    last = value.get("last")
    if (
        isinstance(last, dict)
        and _is_count(last.get("chars"))
        and _is_count(last.get("tokens"))
    ):
        room["last"] = {"chars": last["chars"], "tokens": last["tokens"]}
        rate = last.get("rate")
        if (
            isinstance(rate, (int, float))
            and not isinstance(rate, bool)
            and math.isfinite(rate)
            and rate > 0
        ):
            room["last"]["rate"] = rate
    level = value.get("level")
    if (
        isinstance(level, dict)
        and isinstance(level.get("turn"), str)
        and _is_count(level.get("stage"))
        and _is_count(level.get("trigger"))
        and _is_count(level.get("accepted"))
    ):
        room["level"] = {
            "turn": level["turn"],
            "stage": level["stage"],
            "trigger": level["trigger"],
            "accepted": level["accepted"],
        }
    return room


def forwarded_room(
    held: dict[str, Any], native: Literal["clearing", "compaction"] | None = None
) -> dict[str, Any]:
    """What the server forwards a run of `held`: what it was counted at and the turn's level. What
    was cleared and left out is already in the messages it sends, so it is not sent twice."""
    slim: dict[str, Any] = {"v": 1, "cleared": []}
    if held.get("last"):
        slim["last"] = held["last"]
    if held.get("level"):
        slim["level"] = held["level"]
    return {"held": slim, "native": native} if native else {"held": slim}


def read_forwarded_room(forwarded_props: Any) -> dict[str, Any] | None:
    """The room a run was forwarded, `{"held": ..., "native"?: "clearing" | "compaction"}`, or None
    (a run from a server that forwards none)."""
    value = (
        forwarded_props.get(CONTEXT_ROOM_PROP)
        if isinstance(forwarded_props, dict)
        else None
    )
    held = read_held_room(value.get("held") if isinstance(value, dict) else None)
    if held is None:
        return None
    native = value.get("native")
    return (
        {"held": held, "native": native}
        if native in ("clearing", "compaction")
        else {"held": held}
    )


def read_room_report(value: Any) -> dict[str, Any] | None:
    """A Bot's report (`{"level"?, "firstCallTokens"?}`), or None where it is not one."""
    if not isinstance(value, dict):
        return None
    report: dict[str, Any] = {}
    level = value.get("level")
    if (
        isinstance(level, dict)
        and _is_count(level.get("stage"))
        and _is_count(level.get("trigger"))
        and _is_count(level.get("accepted"))
    ):
        report["level"] = {
            "stage": level["stage"],
            "trigger": level["trigger"],
            "accepted": level["accepted"],
        }
    tokens = value.get("firstCallTokens")
    if _is_count(tokens) and tokens > 0:
        report["firstCallTokens"] = tokens
    return report or None


def steps_aside(
    route: dict[str, Any] | None, *, clearing_sent: bool, compaction_on: bool
) -> Literal["clearing", "compaction"] | None:
    """Whether the room steps aside on `route` (see `stepsAside` in the TypeScript)."""
    if not route:
        return None
    if route["context"].get("native_compaction") and compaction_on:
        return "compaction"
    if (
        route["context"].get("native_clearing")
        and clearing_sent
        and room_rule_of(route)["kind"] != "compact"
    ):
        return "clearing"
    return None


def native_clear_at_least(trigger: float, table: dict[str, Any] | None = None) -> int:
    """The least one of Anthropic's own clearings must free: from the trigger down to the room's
    low mark, never under the table's `clear_at_least_tokens` (`nativeClearAtLeast` in the
    TypeScript, which says why)."""
    table = CONTEXT_ROOM if table is None else table
    return max(
        table["clear_at_least_tokens"],
        math.floor(trigger * (1 - table["low_share"])),
    )


def anthropic_clearing(
    route: dict[str, Any] | None,
    trigger: float,
    latest_step_results: int = 0,
    table: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    """Anthropic's own clearing (`clear_tool_uses_20250919`) with the room's numbers, for a route
    whose table row offers it, or None. Returned as `{"beta", "context_management"}`, the keyword
    the Anthropic Python SDK takes (the TypeScript's `contextManagement`)."""
    table = CONTEXT_ROOM if table is None else table
    native = ((route or {}).get("context") or {}).get("native_clearing")
    if not native or native.get("kind") != "anthropic_context_editing":
        return None
    # Never on a Claude Code ("compact") route: it sends no clearing (see the TypeScript).
    if room_rule_of(route)["kind"] == "compact":
        return None
    edit: dict[str, Any] = {
        "type": native["edit"],
        "trigger": {"type": "input_tokens", "value": math.floor(trigger)},
        "keep": {
            "type": "tool_uses",
            "value": max(table["keep_recent_results"], latest_step_results),
        },
    }
    if native.get("clear_at_least"):
        edit["clear_at_least"] = {
            "type": "input_tokens",
            "value": native_clear_at_least(trigger, table),
        }
    edit["exclude_tools"] = list(NEVER_CLEARED)
    return {"beta": native["beta"], "context_management": {"edits": [edit]}}

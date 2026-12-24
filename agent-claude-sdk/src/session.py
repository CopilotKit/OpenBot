"""Claude's thinking, carried with each step from one run to the next, the AG-UI way.

WHERE IT WAS LOST. A step this harness carries on in the Claude Code query that made it keeps its
thinking: Claude Code holds the whole loop and sends every thinking block back, signed and
unmodified, as Anthropic asks (seen on the wire: each later request of one query carries every
earlier step's block). Every other run is a new query (`replay`), and the person's next message is
always one. The replay sends the whole thread as one labelled user message, so the new turn was sent
none of the thinking before it, and none of the conversation as Claude Code had sent it, so nothing
of it was read from the prompt cache either.

WHAT CHANGES. Two things.

1. The AG-UI way, for every caller and every engine: a step's content goes out with its message as a
   REASONING_ENCRYPTED_VALUE in OpenBot's one format (`shared/reasoning_carry.py`), which AG-UI says
   the caller stores with the message and returns unmodified, and a snapshot restates
   (https://docs.ag-ui.com/spec/draft/events/reasoning). A thread can then move to another engine
   with its thinking, and a value never goes to another producer.

2. The way Claude Code itself goes on with a conversation: a new turn resumes the Claude Code
   session the last turn ended in (the Agent SDK's `resume`,
   https://code.claude.com/docs/en/agent-sdk/sessions), and is asked only what came since: the
   person's words, and any turn another engine took in between, quoted.
   Claude Code's own transcript is the history, exactly as it was sent: every step's thinking, valid,
   and every earlier request's prefix, cached. Anthropic: "You have nothing to change if ... Claude
   Code ... manages your conversation history"
   (https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks).
   Only where that session is this thread: the thread still starts with exactly what the session
   held when its last turn ended (`fingerprint`). Anything else (an edited or regenerated message,
   a turn that ended on an error or waiting on a call) is replayed as before.

WHICHEVER SERVER TAKES THE TURN. Claude Code keeps a session's transcript on the disk of the machine
that ran it, so a turn that reached another replica, or a restarted one, had no session to go on in
and was replayed: none of the thinking, none of the cache. The Agent SDK's way to "resume across
hosts" is a `SessionStore`: the SDK mirrors every transcript entry Claude Code writes to the store's
`append`, and on `resume` reads them back with `load` and lays them out for Claude Code before it
starts (https://code.claude.com/docs/en/agent-sdk/session-storage). The store here is the thread,
the AG-UI way: the entries a turn added (`TranscriptStore`) go out with the turn's last message, in
the `session` field of its value, and come back with the thread on the next run, whichever process
takes it. OpenBot keeps every message's value with the thread for every Bot, so nothing here needs a
store of its own. Each part is compressed, signed with a key only this harness's replicas hold
(`MANAGED_AGENT_TOKEN`) and bound to the thread, so only a transcript this harness wrote for this
thread is ever handed to Claude Code; anything else is replayed.

WHY NOT A SESSION BUILT FROM THE THREAD. Tried and measured live on Claude Opus 5.5 on 11 Dec 2026:
the Agent SDK resumes such a session, and every thinking block in it came back `thinking_dropped`,
`prefix_binding_mismatch`, 18 of 18. Claude Code opens each query with its own preamble (the
environment, the model, the date) after the first prompt, and a session written from outside it
cannot say it as Claude Code did, so every block's prefix differs. Claude Code's own entries, carried
whole, say it exactly as it did.
"""

import base64
import hashlib
import hmac
import json
import logging
import math
import os
import secrets
import sys
import zlib
from collections import OrderedDict
from dataclasses import dataclass, field
from pathlib import Path

# The modules every Python harness shares: beside this harness in the repository, at /shared in the
# image the Dockerfile builds.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from reasoning_carry import REASONING_FORMAT, artefact, family_for, read_artefact, route_at  # noqa: E402

from .replay import (  # noqa: E402
    HISTORY_ENDS,
    HISTORY_OPENS,
    RESULT_CHARS,
    _cut_result,
    _entry_blocks,
    _read_as_a_command,
    conversation_rows,
)

logger = logging.getLogger(__name__)

# Switches that move Claude Code off Anthropic's Messages API (code.claude.com/docs/en/env-vars).
_OTHER_CLOUDS = ("CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY")

# The most one message's value holds of a transcript, as base64. OpenBot keeps a value up to 1 MiB
# and none past it; the step's own reasoning and the fields around it fit in what is left. A turn
# whose entries need more parts than it has messages is not carried, and its next turn is replayed.
PART_CHARS = 512 * 1024

# The values this process sent, kept for a caller that does not return them: a turn this process
# takes again still goes on in its session. A run resumed from the store leaves no transcript on
# this disk, so these are the only copy here. Bounded by size, the threads used longest ago let go.
REMEMBERED_BYTES = 64 * 1024 * 1024

# The AG-UI CUSTOM event that tells the caller a turn's reasoning could not be handed on, with
# `value.reason` a word. OpenBot counts it for the agents' alert; any Bot may send it the same way.
NOT_CARRIED_EVENT = "openbot.reasoning-not-carried"

# What a signature is over, so a value signed for one purpose is never read as another.
_PURPOSE = b"openbot.claude-code-session/1"
# Signs this process's values when no server token is set (a test, a script): only this process
# then reads them back.
_PROCESS_KEY = secrets.token_bytes(32)


def thinking_family(model):
    """`anthropic` where this run's Claude is called on a route whose thinking goes back as a signed
    block (`reasoning.carry: signed_block` in shared/model-call-policy.json), else None. Claude
    Code on Amazon Bedrock, Google Vertex or Microsoft Foundry is not on the Messages API this
    format is written for."""
    if any((os.environ.get(name) or "").strip() not in ("", "0", "false") for name in _OTHER_CLOUDS):
        return None
    route = route_at("anthropic", model or "", os.environ.get("ANTHROPIC_BASE_URL"))
    return family_for(route, "anthropic")


class StepContent:
    """Each step's content as Claude streamed it, in order: thinking with its signature, redacted
    thinking, words and calls. Read from the raw stream, before anything here turns a progress
    update into words (progress.py), and before the SDK's own parsing, which keeps no redacted
    block."""

    def __init__(self):
        self.model = None
        self.stream = None
        self.blocks = {}
        self.done = None
        self.whole = {}

    def feed(self, message):
        if getattr(message, "parent_tool_use_id", None):
            return
        event = getattr(message, "event", None)
        if isinstance(event, dict):
            self._event(event)
            return
        # A message Claude Code fetched without streaming: its blocks, handed over whole, one
        # AssistantMessage a block under the one API id. A streamed message's own blocks, which
        # Claude Code also hands over whole, are already counted from its stream.
        content = getattr(message, "content", None)
        message_id = getattr(message, "message_id", None)
        if message_id is not None and message_id != self.stream and isinstance(content, list):
            parts = self.whole.setdefault(message_id, [])
            for block in content:
                kind = type(block).__name__
                if kind == "ThinkingBlock":
                    parts.append({"type": "thinking", "thinking": block.thinking, "signature": block.signature})
                elif kind == "TextBlock":
                    parts.append({"type": "text", "text": block.text})
                elif kind == "ToolUseBlock":
                    parts.append({"type": "tool_use", "id": block.id, "name": block.name})
            if parts:
                self.done = (getattr(message, "model", None), list(parts))

    def _event(self, event):
        kind = event.get("type")
        if kind == "message_start":
            started = event.get("message") or {}
            self.model, self.stream = started.get("model"), started.get("id")
            self.blocks = {}
        elif kind == "content_block_start":
            block = dict(event.get("content_block") or {})
            if block.get("type") == "thinking":
                block = {"type": "thinking", "thinking": block.get("thinking") or "", "signature": block.get("signature") or ""}
            elif block.get("type") == "text":
                block = {"type": "text", "text": block.get("text") or ""}
            self.blocks[event.get("index")] = block
        elif kind == "content_block_delta":
            block = self.blocks.get(event.get("index"))
            delta = event.get("delta") or {}
            if block is None:
                return
            if delta.get("type") == "thinking_delta":
                block["thinking"] = block.get("thinking", "") + (delta.get("thinking") or "")
            elif delta.get("type") == "signature_delta":
                block["signature"] = block.get("signature", "") + (delta.get("signature") or "")
            elif delta.get("type") == "text_delta":
                block["text"] = block.get("text", "") + (delta.get("text") or "")
        elif kind == "message_stop" and self.blocks:
            self.done = (self.model, [self.blocks[index] for index in sorted(self.blocks, key=lambda at: at or 0)])
            self.blocks = {}

    def take(self, family):
        """The value of the step that has just ended, or None where it carries none."""
        if self.done is None:
            return None
        model, parts = self.done
        self.done = None
        return artefact(family, model or "", parts)


def fingerprint(rows):
    """What a run of the thread's rows is, for telling whether a session still holds it: each
    person's or system row by its words, each step by its id, each result by the call it answers."""

    def one(row):
        if row.role == "assistant":
            return f"a:{row.id}"
        if row.role == "tool":
            return f"t:{row.tool_call_id}"
        content = row.model_dump(by_alias=True, exclude_none=True, exclude={"encrypted_value"}).get("content")
        digest = hashlib.sha256(json.dumps(content, sort_keys=True).encode()).hexdigest()[:16]
        return f"{row.role[0]}:{digest}"

    return [one(row) for row in rows]


def held_rows(messages, model_only):
    """The thread's rows as a session holds them: one result for each call. A turn that ends
    cleanly restates the thread in its snapshot, one result a call; a turn that ended on an error
    leaves the caller holding each result twice, as the browser sent it and as the run streamed it
    back, which is still the one result Claude Code holds."""
    rows, answered = [], set()
    for row in conversation_rows(messages, model_only):
        if row.role == "tool":
            if row.tool_call_id in answered:
                continue
            answered.add(row.tool_call_id)
        rows.append(row)
    return rows


def held_digest(rows):
    """One short value for the thread's rows a session holds (`fingerprint`)."""
    return hashlib.sha256(json.dumps(fingerprint(rows)).encode()).hexdigest()


class TranscriptStore:
    """The Agent SDK's `SessionStore` for one query (https://code.claude.com/docs/en/agent-sdk/session-storage).

    `load` hands the SDK the transcript the thread carried, which it lays out for Claude Code to
    resume. `append` takes each batch of entries Claude Code writes from then on, which the SDK
    flushes before it passes on the turn's result: what the turn added, for its last message.

    Subagent transcripts (a `subpath`) are not kept: this harness gives Claude Code no agent tool.
    """

    def __init__(self, loaded=None, turn=0, before=()):
        # The transcript the thread carried, by session id.
        self._loaded = dict(loaded or {})
        # The turns the session has ended so far: this query's is the next one.
        self.turn = turn
        # The thread's message ids when the query started: every other message is this turn's.
        self.before = frozenset(before)
        self._added = {}
        self._seen = set()

    async def append(self, key, entries):
        if key.get("subpath"):
            return
        added = self._added.setdefault(key["session_id"], [])
        for entry in entries:
            # A batch the SDK sends again after a failed write may repeat entries already kept.
            uuid = entry.get("uuid") if isinstance(entry, dict) else None
            if uuid:
                if uuid in self._seen:
                    continue
                self._seen.add(uuid)
            added.append(entry)

    async def load(self, key):
        if key.get("subpath"):
            return None
        entries = self._loaded.get(key.get("session_id"))
        return list(entries) if entries else None

    def added(self, session_id):
        """Every entry Claude Code wrote to `session_id` in this query, in order."""
        return list(self._added.get(session_id, ()))

    def session_id(self):
        """The session this query went on in, or the one it started: None before Claude Code wrote."""
        return next(iter(self._loaded), None) or next(iter(self._added), None)


def _signing_key():
    """The key a part is signed with: one every replica of this harness holds and a caller doesn't
    know, the token the server reaches it with. Without one, this process's own."""
    token = (os.environ.get("MANAGED_AGENT_TOKEN") or "").strip()
    if not token:
        return _PROCESS_KEY
    return hmac.new(token.encode("utf-8"), _PURPOSE, hashlib.sha256).digest()


_SIGNED = ("id", "turn", "part", "parts", "rows", "held", "data")


def _signature(thread_id, part):
    signed = json.dumps([thread_id, *(part.get(name) for name in _SIGNED)], separators=(",", ":"))
    return hmac.new(_signing_key(), signed.encode("utf-8"), hashlib.sha256).hexdigest()


def session_parts(thread_id, session_id, turn, entries, rows, targets):
    """The turn's entries as signed parts, one for each of the last of `targets` (the turn's
    messages, in order) it needs, by message id; {} where there is nothing to carry; None where
    they don't fit."""
    if not entries or not targets:
        return {}
    data = base64.b64encode(zlib.compress(json.dumps(entries, separators=(",", ":")).encode("utf-8"), 9)).decode("ascii")
    count = max(1, math.ceil(len(data) / PART_CHARS))
    if count > len(targets):
        logger.warning(
            "A turn's Claude Code transcript (%s characters) does not fit its %s messages; the next turn is replayed",
            len(data),
            len(targets),
        )
        return None
    size = math.ceil(len(data) / count)
    parts = {}
    for at, message_id in enumerate(targets[-count:]):
        part = {
            "id": session_id,
            "turn": turn,
            "part": at,
            "parts": count,
            "rows": len(rows),
            "held": held_digest(rows),
            "data": data[at * size : (at + 1) * size],
        }
        part["mac"] = _signature(thread_id, part)
        parts[message_id] = part
    return parts


def with_session(value, model, part):
    """A step's value with a part of the session in it: its reasoning as it was, and `session`.

    In OpenBot's one format, so every engine still reads the step's reasoning from it, and an
    engine that knows nothing of `session` passes over it."""
    parsed = read_artefact(value) or {"format": REASONING_FORMAT, "family": "anthropic", "model": model or "", "parts": []}
    return json.dumps({**parsed, "session": part}, ensure_ascii=False, separators=(",", ":"))


def _session_part(thread_id, value):
    """The signed session part in a value, verified; None for anything else."""
    parsed = read_artefact(value)
    part = parsed.get("session") if parsed else None
    if not isinstance(part, dict) or not isinstance(part.get("mac"), str):
        return None
    if not isinstance(part.get("data"), str) or not isinstance(part.get("id"), str):
        return None
    if not all(isinstance(part.get(name), int) for name in ("turn", "part", "parts", "rows")):
        return None
    if not hmac.compare_digest(part["mac"], _signature(thread_id, part)):
        return None
    return part


@dataclass
class Carried:
    """The Claude Code session a thread carries: its entries, the turns it ended and what it held."""

    session_id: str
    turn: int
    rows: int
    held: str
    entries: list = field(default_factory=list)


def carried_session(thread_id, messages, remembered=None):
    """The session the thread's latest carried turn ended in, whole from its first turn, or None.

    Read from each step's value, or, for a message whose value the caller didn't send back, the one
    this process sent (`remembered`). Only parts signed for this thread; only a session every one of
    whose turns is all there."""
    remembered = remembered or {}
    found = []
    for message in messages:
        if getattr(message, "role", None) != "assistant":
            continue
        part = _session_part(thread_id, getattr(message, "encrypted_value", None)) or _session_part(
            thread_id, remembered.get(message.id)
        )
        if part is not None:
            found.append(part)
    if not found:
        return None
    session_id = found[-1]["id"]
    turns = {}
    for part in found:
        if part["id"] == session_id:
            turns.setdefault(part["turn"], {})[part["part"]] = part
    last = max(turns)
    entries = []
    for turn in range(last + 1):
        parts = turns.get(turn)
        if not parts:
            return None
        count = next(iter(parts.values()))["parts"]
        if sorted(parts) != list(range(count)) or any(p["parts"] != count for p in parts.values()):
            return None
        try:
            data = "".join(parts[at]["data"] for at in range(count))
            entries.extend(json.loads(zlib.decompress(base64.b64decode(data, validate=True))))
        except (ValueError, zlib.error):
            return None
    end = turns[last][0]
    return Carried(session_id, last, end["rows"], end.get("held") or "", entries)


class Sessions:
    """Where a thread's next turn goes on: the Claude Code session its thread carries."""

    def __init__(self):
        # The session values this process sent, by thread, then by message (`REMEMBERED_BYTES`).
        self._remembered = OrderedDict()
        self._remembered_bytes = 0

    def remember(self, thread_id, values):
        """Keep the session values a turn of `thread_id` sent, by message id."""
        if not thread_id or not values:
            return
        kept = self._remembered.pop(thread_id, {})
        self._remembered_bytes -= sum(len(value) for value in kept.values())
        kept.update(values)
        self._remembered[thread_id] = kept
        self._remembered_bytes += sum(len(value) for value in kept.values())
        while self._remembered_bytes > REMEMBERED_BYTES and len(self._remembered) > 1:
            _, oldest = self._remembered.popitem(last=False)
            self._remembered_bytes -= sum(len(value) for value in oldest.values())

    def resume(self, thread_id, messages, model_only, replay=False):
        """`(session_id, prompt, store)` for a new query that goes on with this thread's own
        session, or `(None, None, store)` to replay the thread as before (always, with `replay`).
        Either way `store` is the query's `TranscriptStore`, which keeps what the turn adds.

        On every route Claude Code runs on: the session is Claude Code's own, which it resumes on
        Amazon Bedrock, Google Cloud and Microsoft Foundry as on Anthropic's API, and thinking is a
        model capability on each ("Vision, PDF input, and extended thinking are model capabilities
        rather than Claude Code features and work on every provider that offers the model",
        https://code.claude.com/docs/en/feature-availability). Only where the session holds exactly
        the thread up to the end of its last turn, and only for a new turn: something the person
        said since. Whatever else came since (another engine's turn on another provider's model) is
        quoted before it. A model switch between Claude models goes on in the session too: Claude
        Code keeps every block and leaves out of each request the blocks of another Claude model.
        """
        before = [message.id for message in messages]
        fresh = TranscriptStore(before=before)
        if replay:
            return None, None, fresh
        carried = carried_session(thread_id, messages, self._remembered.get(thread_id))
        if carried is None:
            return None, None, fresh
        rows = held_rows(messages, model_only)
        if len(rows) < carried.rows or held_digest(rows[: carried.rows]) != carried.held:
            return None, None, fresh
        since = rows[carried.rows :]
        # Something to go on with: the person's words, or a note OpenBot added in their role (a
        # check after a silent ending, a nudge to carry on). A note goes on in the session as the
        # prompt, as Claude Code's own notes go on in its session; replayed, the whole thread was
        # sent again with nothing of it cached. Whose words they are is the replay's question
        # (`_is_request`), not this one.
        if not any(row.role == "user" for row in since):
            return None, None, fresh
        # Turns another engine added since (another provider's model, say) go after the session as
        # the conversation they are, quoted as the replay quotes every turn, without any reasoning
        # value. Anthropic: "A turn from another provider's model goes at the end ... Claude's
        # earlier thinking stays valid"
        # (https://platform.claude.com/docs/en/build-with-claude/preserved-thinking).
        quoted = any(row.role not in ("user", "system") for row in since)
        prompt = [
            *([{"type": "text", "text": HISTORY_OPENS}] if quoted else []),
            *(block for row in since for block in _entry_blocks(_cut_result(row, RESULT_CHARS), strict=model_only)),
        ]
        if _read_as_a_command(prompt[-1]):
            prompt.append({"type": "text", "text": HISTORY_ENDS})
        store = TranscriptStore({carried.session_id: carried.entries}, carried.turn + 1, before)
        return carried.session_id, prompt, store

    def ended(self, thread_id, session_id, store, messages, model_only, values, model):
        """A turn of `thread_id` on `model` ended cleanly in `session_id`, its thread now `messages`
        (the turn's closing snapshot). `values` holds each of its steps' values, by message id.

        `(values, carried)`: the values of the turn's last messages, each with a part of what the
        turn added to the session, by message id; and False where that didn't fit, so the next turn
        is replayed and the caller is told (`NOT_CARRIED_EVENT`)."""
        if not thread_id or not session_id or store is None:
            return {}, True
        return self._carry(thread_id, session_id, store, messages, model_only, values, model)

    def failed(self, thread_id, store, messages, model_only, values, model):
        """A turn of `thread_id` on `model` ended on an error, the thread as the caller holds it
        `messages` (the last run's input: what the failed run streamed is not counted on). As
        `ended`: the session goes on after an error as after a clean end, the Agent SDK's way
        ("Recover from a limit ... resume", https://code.claude.com/docs/en/agent-sdk/sessions) and
        Claude Code's own (the next message after an API error goes on in the same session). The
        steps the caller holds carry it; a turn that failed before any did is replayed."""
        if not thread_id or store is None or store.session_id() is None:
            return {}, True
        return self._carry(thread_id, store.session_id(), store, messages, model_only, values, model)

    def _carry(self, thread_id, session_id, store, messages, model_only, values, model):
        targets = [
            message.id
            for message in messages
            if getattr(message, "role", None) == "assistant" and message.id not in store.before
        ]
        rows = held_rows(messages, model_only)
        parts = session_parts(thread_id, session_id, store.turn, store.added(session_id), rows, targets)
        if parts is None:
            return {}, False
        changed = {message_id: with_session(values.get(message_id), model, part) for message_id, part in parts.items()}
        self.remember(thread_id, changed)
        return changed, True

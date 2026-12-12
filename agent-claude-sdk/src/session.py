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
   Only where that session is this thread: this process ran it to the end of its turn, and the
   thread still starts with exactly what it held (`fingerprint`). Anything else (another process,
   an edited or regenerated message, a turn that ended on an error or waiting on a call) is
   replayed as before.

WHY NOT A SESSION BUILT FROM THE THREAD. Tried and measured live on Claude Opus 5.5 on 11 Dec 2026:
the Agent SDK resumes such a session (`session_store`), and every thinking block in it came back
`thinking_dropped`, `prefix_binding_mismatch`, 18 of 18. Claude Code opens each query with its own
preamble (the environment, the model, the date) after the first prompt, and a session written from
outside it cannot say it as Claude Code did, so every block's prefix differs. Sending blocks the API
then drops buys nothing. Carrying thinking across processes needs Claude Code's own transcript kept
beside the thread (a `SessionStore` the server holds, the SDK's way to "resume across hosts").
"""

import hashlib
import json
import os
import sys
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path

# The modules every Python harness shares: beside this harness in the repository, at /shared in the
# image the Dockerfile builds.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from reasoning_carry import artefact, family_for, route_at  # noqa: E402

from .replay import (  # noqa: E402
    HISTORY_ENDS,
    HISTORY_OPENS,
    RESULT_CHARS,
    _cut_result,
    _entry_blocks,
    _read_as_a_command,
    conversation_rows,
)

# Switches that move Claude Code off Anthropic's Messages API (code.claude.com/docs/en/env-vars).
_OTHER_CLOUDS = ("CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY")

# How many threads' sessions one process remembers to resume. Claude Code keeps each session's
# transcript on disk itself, as it always has; this is only which session each thread ended in.
KEPT_THREADS = 2000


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


@dataclass
class KeptSession:
    """The Claude Code session a thread's last turn ended in, and the thread's rows it holds."""

    session_id: str
    held: list


class Sessions:
    """Which Claude Code session each thread's last turn ended in, in this process."""

    def __init__(self):
        self._kept = OrderedDict()

    def ended(self, thread_id, session_id, messages, model_only):
        """A turn of `thread_id` ended cleanly in `session_id`, holding `messages`."""
        if not thread_id or not session_id:
            return
        self._kept[thread_id] = KeptSession(session_id, fingerprint(conversation_rows(messages, model_only)))
        self._kept.move_to_end(thread_id)
        while len(self._kept) > KEPT_THREADS:
            self._kept.popitem(last=False)

    def forget(self, thread_id):
        self._kept.pop(thread_id, None)

    def resume(self, thread_id, messages, model_only, model):
        """`(session_id, prompt)` for a new query that goes on with this thread's own session, or
        None to replay the thread as before.

        Only on a route that carries Claude's thinking, only where the session holds exactly the
        thread up to the end of its last turn, and only for a new turn: something the person said
        since. Whatever else came since (another engine's turn on another provider's model) is
        quoted before it. A model switch between Claude models goes on in the session too: Claude
        Code keeps every block and leaves out of each request the blocks of another Claude model.
        """
        # Taken, whatever is decided: a query that goes on with it adds to it, and only a turn that
        # ends cleanly says again which session holds the thread (`ended`).
        kept = self._kept.pop(thread_id, None)
        if kept is None or thinking_family(model) is None:
            return None
        rows = conversation_rows(messages, model_only)
        held = len(kept.held)
        if fingerprint(rows[:held]) != kept.held:
            return None
        since = rows[held:]
        if not any(row.role == "user" for row in since):
            return None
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
        return kept.session_id, prompt

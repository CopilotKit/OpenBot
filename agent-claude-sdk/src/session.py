"""Claude's thinking, carried with each step from one run to the next, the AG-UI way.

WHERE IT WAS LOST. A step this harness carries on in the Claude Code query that made it keeps its
thinking: Claude Code holds the whole loop and sends every thinking block back, signed and
unmodified, as Anthropic asks (seen on the wire: each later request of one query carries every
earlier step's block). Every other run is a new query, built from the thread alone (`replay`): the
person's next message, a step whose query ran out of time while the person decided, a restart,
another replica. The thread kept each step's words and calls and nothing else, and the replay sends
them as one labelled user message, so a new query was sent no thinking at all and Claude worked its
plan out again (2.2x the time on Claude Opus 5.5, measured live on 11 December 2026).

WHAT CHANGES, AS CLAUDE CODE ITSELF RESUMES A SESSION. A step's content goes out with its message:
a REASONING_ENCRYPTED_VALUE in OpenBot's one format (`shared/reasoning_carry.py`), which AG-UI says
the caller stores with the message and returns unmodified
(https://docs.ag-ui.com/spec/draft/events/reasoning). A new query whose thread holds such a value
resumes a Claude Code session made from the thread (the Agent SDK's `resume` with a
`session_store`, https://code.claude.com/docs/en/agent-sdk/sessions): the conversation up to the
person's message that started the first such step is the one labelled message it always was, and
from there each step is Claude's own assistant message, its thinking first and in place, with its
calls' results after it. Claude Code then sends those blocks back as it does in a query it never
left, and keeps its own recovery: a block the API will not take is dropped and the request sent
again.

WHAT IS NOT SENT. A value of another format, or for another provider, never: AG-UI says an
encrypted value "MUST NOT" go to anything other than the producer that issued it. A thread with no
value this route carries, one over the replay's budget, or one whose calls and results do not pair
up, is replayed as before. Claude on Amazon Bedrock or Google Vertex carries nothing here: the
provider table's Bedrock route returns thinking only where the model gives it back, and neither
route is the Messages API this format is written for.
"""

import json
import os
import sys
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from claude_agent_sdk import InMemorySessionStore, project_key_for_directory

# The modules every Python harness shares: beside this harness in the repository, at /shared in the
# image the Dockerfile builds.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from reasoning_carry import (  # noqa: E402
    anthropic_content,
    artefact,
    carried,
    family_for,
    read_artefact,
    route_at,
)

from .replay import (  # noqa: E402
    CHARS_PER_TOKEN,
    HISTORY_ENDS,
    RESULT_CHARS,
    _cut_result,
    _entry_blocks,
    _read_as_a_command,
    conversation_content,
    conversation_rows,
    estimated_tokens,
)

AG_UI_TOOL_PREFIX = "mcp__ag_ui__"

# What a resumed query is asked when the thread ends on its calls' results rather than the person's
# words. Claude Code takes a call's result only inside the session it resumes, and needs a prompt to
# carry on from, as a person resuming an interrupted session types one.
CARRY_ON = "Carry on from the results above."

# Switches that move Claude Code off Anthropic's Messages API (code.claude.com/docs/en/env-vars).
_OTHER_CLOUDS = ("CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY")


def thinking_family(model):
    """`anthropic` where this run's Claude is called on a route whose thinking goes back as a signed
    block (`reasoning.carry: signed_block` in shared/model-call-policy.json), else None."""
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


def _calls(message):
    """A step's calls as Claude Code knows them: under the name its `ag_ui` server gives each."""
    from .adapter import callable_name

    calls = []
    for call in getattr(message, "tool_calls", None) or []:
        try:
            arguments = json.loads(call.function.arguments or "{}")
        except ValueError:
            return None
        calls.append(
            {
                "id": call.id,
                "name": f"{AG_UI_TOOL_PREFIX}{callable_name(call.function.name)}",
                "input": arguments if isinstance(arguments, dict) else {},
            }
        )
    return calls


def _result_block(message):
    """A call's result as Claude Code sent it: the browser's words, failed where the turn said so."""
    content = _cut_result(message, RESULT_CHARS).content
    failed = False
    if isinstance(content, str) and content.startswith("{"):
        try:
            marked = json.loads(content)
        except ValueError:
            marked = None
        # The mark ag-ui-claude-sdk gives a failed call's result (`_keep_failures` in the adapter).
        if isinstance(marked, dict) and marked.get("error") is True and isinstance(marked.get("content"), str):
            content, failed = marked["content"], True
    block = {
        "type": "tool_result",
        "tool_use_id": message.tool_call_id,
        "content": [{"type": "text", "text": content if isinstance(content, str) else json.dumps(content)}],
    }
    return {**block, "is_error": True} if failed else block


@dataclass
class Resumed:
    """A session made from the thread, and what the query that resumes it is asked."""

    store: InMemorySessionStore
    session_id: str
    prompt: list


async def resumed_from_thread(messages, *, model, model_only, recall, budget, cwd):
    """The session a new query resumes, with Claude's thinking back in each step, or None to replay
    the thread as before (`conversation_content`)."""
    family = thinking_family(model)
    if family is None:
        return None
    rows = conversation_rows(messages, model_only)
    first = next(
        (
            at
            for at, message in enumerate(rows)
            if message.role == "assistant" and carried(getattr(message, "encrypted_value", None), family, model or "")
        ),
        None,
    )
    if first is None:
        return None
    opened = max((at for at in range(first) if rows[at].role == "user"), default=None)
    if opened is None:
        return None

    # The conversation to the person's message that started it, as the query that made the first
    # carried step was asked it.
    turns = [("user", conversation_content(rows[: opened + 1], model_only=model_only, recall=recall, budget=budget))]
    # The model each assistant turn was written by, by its place in `turns`.
    models = {}
    asked = set()
    for message in rows[opened + 1 :]:
        if message.role == "assistant":
            calls = _calls(message)
            if calls is None:
                return None
            value = getattr(message, "encrypted_value", None)
            parts = carried(value, family, model or "")
            # Each step under the model that wrote it: Claude Code sends a step's thinking back only
            # to that model, and leaves it out of a step another model wrote.
            answered = ((read_artefact(value) or {}).get("model") if parts else None) or model or ""
            if parts:
                content = anthropic_content(parts, calls)
            else:
                words = message.content if isinstance(message.content, str) else ""
                content = [
                    *([{"type": "text", "text": words}] if words.strip() else []),
                    *({"type": "tool_use", **call} for call in calls),
                ]
            if not content:
                continue
            if asked:
                return None  # A call before this step was never answered.
            asked = {call["id"] for call in calls}
            turns.append(("assistant", content))
            models[len(turns) - 1] = answered
            continue
        if message.role == "tool":
            if message.tool_call_id not in asked:
                return None
            asked.discard(message.tool_call_id)
            block = _result_block(message)
        else:
            blocks = _entry_blocks(message, strict=model_only)
            block = None
        if turns[-1][0] != "user":
            turns.append(("user", []))
        if block is not None:
            # A call's result leads its message, as the API asks.
            results = [b for b in turns[-1][1] if b.get("type") == "tool_result"]
            others = [b for b in turns[-1][1] if b.get("type") != "tool_result"]
            turns[-1] = ("user", [*results, block, *others])
        else:
            turns[-1] = ("user", [*turns[-1][1], *blocks])
    if asked or turns[-1][0] != "user" or len(turns) < 3:
        return None

    # What the resumed query is asked: the person's words since the last step, or to carry on from
    # its results, which stay in the session where Claude Code reads them as the results they are.
    last = turns.pop()[1]
    results = [block for block in last if block.get("type") == "tool_result"]
    prompt = [block for block in last if block.get("type") != "tool_result"] or [{"type": "text", "text": CARRY_ON}]
    if results:
        turns.append(("user", results))
    if _read_as_a_command(prompt[-1]):
        prompt.append({"type": "text", "text": HISTORY_ENDS})

    cost = sum(
        estimated_tokens([b for b in content if b.get("type") in ("text", "image")])
        + sum(len(json.dumps(b)) for b in content if b.get("type") not in ("text", "image")) / CHARS_PER_TOKEN
        for _, content in turns
    ) + estimated_tokens(prompt)
    if cost > budget:
        return None

    session_id = str(uuid.uuid4())
    now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    entries, parent = [], None
    for at, (role, content) in enumerate(turns):
        here = str(uuid.uuid4())
        message = (
            {"role": "user", "content": content}
            if role == "user"
            else {
                "id": f"msg_{uuid.uuid4().hex}",
                "type": "message",
                "role": "assistant",
                "model": models.get(at) or model or "",
                "content": content,
                "stop_reason": "tool_use" if any(b.get("type") == "tool_use" for b in content) else "end_turn",
                "stop_sequence": None,
                "usage": {"input_tokens": 0, "output_tokens": 0},
            }
        )
        entries.append(
            {
                "type": role,
                "uuid": here,
                "parentUuid": parent,
                "sessionId": session_id,
                "isSidechain": False,
                "userType": "external",
                "cwd": cwd,
                "timestamp": now,
                "message": message,
            }
        )
        parent = here
    store = InMemorySessionStore()
    await store.append({"project_key": project_key_for_directory(cwd), "session_id": session_id}, entries)
    return Resumed(store=store, session_id=session_id, prompt=prompt)

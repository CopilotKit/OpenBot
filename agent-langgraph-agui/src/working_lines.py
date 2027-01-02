"""The lines a model writes about its work, said as progress lines in the turn's fold, never as its answer.

TWO KINDS, ONE RULE (shared/progress-update.ts, ported in shared/progress_update.py):
- A Claude model asked for its progress updates (progress_updates.py) writes each one as a thinking
  block with text of its own, before the call it introduces.
- OpenAI's Responses API marks each assistant message with a `phase`: "commentary" for an update
  while it works, such as the preamble before a call, "final_answer" for the answer
  (developers.openai.com/api/docs/guides/reasoning, "phase parameter"). `is_working_phase`.

Before, this engine streamed both as the Bot's words, so a line about its own work ("I'll separate
decisions like that from updates...") sat at the top of the Bot's reply. The LangGraph (TypeScript)
engine and the server's built-in agent send them on AG-UI's reasoning channel, where the apps draw a
status line in the turn's fold; now this engine does too.

HOW A MARK ARRIVES. langchain-openai streams a Responses message item's `phase` as a text block with
no words of its own (`{"type": "text", "text": "", "phase": ...}`) at `response.output_item.added`,
before that message's words, which then arrive unmarked. So a mark says what every text block after
it is, until the next mark: a model that marks one message marks them all, and a message with no
mark is words, as every model's were before.

WHAT IS SAID. A line is held until it ends (the next message or block, a call starting, the step's
end), then said once, whole, as REASONING_START / REASONING_MESSAGE_* / REASONING_END, before what
ended it. A line that is not a progress line (empty, or about its own input) is dropped by the same
rule, never shown. A step that ends the turn with a line and nothing else (no call, no words of its
own) says it as its words, so no turn ends silent.

THE MODEL'S OWN HISTORY IS NEVER CHANGED. Only the AG-UI side changes: the streamed chunks, and the
snapshot the conversation is kept as, which has each line as a reasoning row before its step's
message and the step's own words as the message's. The graph's state keeps the model's message as
it gave it, thinking blocks, signatures and phases intact, so every later step of the run sends it
back as it was; a later run gets it back from the step's reasoning value (reasoning.py).
"""

from __future__ import annotations

import json
import logging
import sys
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from progress_update import is_progress_line, is_working_phase  # noqa: E402

logger = logging.getLogger(__name__)


def _get(value: Any, key: str) -> Any:
    return value.get(key) if isinstance(value, dict) else getattr(value, key, None)


def own_words(content: Any) -> str:
    """A step's words of its own: its text, less any the model marked as about its work."""
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    phase = None
    words = []
    for block in content:
        if not isinstance(block, dict):
            continue
        if "phase" in block:
            phase = block.get("phase")
        text = block.get("text")
        if block.get("type") == "text" and isinstance(text, str) and not is_working_phase(phase):
            words.append(text)
    return "".join(words)


@dataclass
class _Step:
    """One model step as it streams: the mark in force and the line held."""

    phase: Any = None
    held: str = ""
    # Where the held line came from: the Claude thinking block, or a marked message (None).
    block: Any = None
    marked: bool = False
    chunk_id: str | None = None
    words: bool = False
    called: bool = False
    # Each line said as a progress line, with the id of the reasoning row it was said as.
    shown: list = field(default_factory=list)
    # The line the step ended the turn with, said as its words.
    spoken: str = ""


@dataclass
class WorkingLines:
    """A run's working lines: whether it asked Claude for updates, and what each step said."""

    # The run asked its Claude model for progress updates: every thinking block with text is one.
    asked: bool = False
    # Each step as it streams, by its LangChain run id.
    steps: dict = field(default_factory=dict)
    # What each finished step said, by the id of the message it ended as.
    shown: dict = field(default_factory=dict)
    spoken: dict = field(default_factory=dict)
    own: dict = field(default_factory=dict)
    # The thread's reasoning rows, by the id of the message each stands before (None: at the end).
    thread_rows: dict = field(default_factory=dict)

    def remember_thread(self, messages) -> None:
        """The reasoning rows the thread came with, each before the message it stood before.

        They never reach the model (whole_thread.py), so the graph's snapshot has none of them; the
        snapshot restates them, or the caller's thread would lose every earlier turn's fold.
        """
        rows: list = []
        for message in messages or []:
            if getattr(message, "role", None) == "reasoning":
                rows.append(message)
                continue
            if rows:
                self.thread_rows.setdefault(getattr(message, "id", None), []).extend(rows)
                rows = []
        if rows:
            self.thread_rows.setdefault(None, []).extend(rows)

    def take(self, event) -> tuple[list[tuple[str, str]], Any]:
        """A streamed chunk: the lines it ends, to be said before it, and the chunk less any line."""
        if event.get("event") != "on_chat_model_stream":
            return [], event
        chunk = (event.get("data") or {}).get("chunk")
        step = self.steps.setdefault(event.get("run_id"), _Step())
        chunk_id = _get(chunk, "id")
        if isinstance(chunk_id, str) and chunk_id:
            step.chunk_id = chunk_id
        content = _get(chunk, "content")
        ended: list[tuple[str, str]] = []
        changed = False
        kept: list = []
        if isinstance(content, str):
            if content:
                ended += self._end(step)
                step.words = True
        elif isinstance(content, list):
            for position, block in enumerate(content):
                if not isinstance(block, dict):
                    kept.append(block)
                    continue
                kind = block.get("type")
                if "phase" in block:
                    # A new message begins: the line held ends, and its mark says what it is.
                    ended += self._end(step)
                    step.phase = block.get("phase")
                index = block.get("index", position)
                if self.asked and kind == "thinking":
                    # Every thinking block is the model's; one with text is a progress update.
                    changed = True
                    if step.held and (not step.marked and step.block != index):
                        ended += self._end(step)
                    text = block.get("thinking")
                    if isinstance(text, str) and text:
                        step.block, step.marked = index, False
                        step.held += text
                    continue
                if kind == "text" and is_working_phase(step.phase):
                    changed = True
                    text = block.get("text")
                    if isinstance(text, str) and text:
                        step.block, step.marked = None, True
                        step.held += text
                    continue
                # Anything else the model says ends the line held, which is said before it.
                if step.held and not (kind == "text" and not block.get("text")):
                    ended += self._end(step)
                if kind == "text" and block.get("text"):
                    step.words = True
                kept.append(block)
        # A call starting ends the line held: it is said before the call it introduces.
        if any(_get(call, "name") for call in (_get(chunk, "tool_call_chunks") or [])):
            ended += self._end(step)
            step.called = True
        if not changed:
            return ended, event
        # A new list and a new chunk: the chunk the model client aggregates is never changed.
        rest = kept if kept else ""
        clean = (
            {**chunk, "content": rest}
            if isinstance(chunk, dict)
            else chunk.model_copy(update={"content": rest})
        )
        return ended, {**event, "data": {**event["data"], "chunk": clean}}

    def finish(self, event) -> tuple[list[tuple[str, str]], str]:
        """A step ended: the line held, said as a progress line, or as its words where it made no
        call and said nothing of its own (so no turn ends silent)."""
        if event.get("event") != "on_chat_model_end":
            return [], ""
        step = self.steps.get(event.get("run_id"))
        if step is None:
            return [], ""
        output = (event.get("data") or {}).get("output")
        answered = step.words or step.called or bool(_get(output, "tool_calls"))
        if answered or not step.held.strip():
            return self._end(step), ""
        step.spoken, step.held = step.held, ""
        return [], step.spoken

    def as_chunk(self, event, words: str):
        """The step's line as a streamed chunk of its words, under the step's own message id."""
        from langchain_core.messages import AIMessageChunk

        step = self.steps.get(event.get("run_id")) or _Step()
        output = (event.get("data") or {}).get("output")
        message_id = step.chunk_id or _get(output, "id")
        chunk = AIMessageChunk(content=words, **({"id": message_id} if message_id else {}))
        return {**event, "event": "on_chat_model_stream", "data": {"chunk": chunk}}

    def ended(self, event) -> None:
        """A step ended: what it said is kept under the id of the message it ended as."""
        if event.get("event") != "on_chat_model_end":
            return
        step = self.steps.pop(event.get("run_id"), None)
        output = (event.get("data") or {}).get("output")
        message_id = _get(output, "id")
        if step is None or not isinstance(message_id, str):
            return
        if step.shown:
            self.shown[message_id] = list(step.shown)
        if step.spoken:
            self.spoken[message_id] = step.spoken
        if step.shown or step.spoken:
            self.own[message_id] = own_words(_get(output, "content"))

    def holds(self, message_id) -> bool:
        """Whether a step said anything: a line in the fold, or its line as its words."""
        return message_id in self.shown or message_id in self.spoken

    def in_snapshot(self, snapshot):
        """The snapshot, each step's lines as reasoning rows before its message, which keeps only
        its own words (or its line, where it ended the turn with one), and the thread's earlier rows
        where they stood."""
        if not (self.shown or self.spoken or self.thread_rows):
            return snapshot
        from ag_ui.core import ReasoningMessage

        present = {getattr(message, "id", None) for message in snapshot.messages}
        messages = []

        def restate(rows) -> None:
            for row in rows:
                if row.id not in present:
                    present.add(row.id)
                    messages.append(row)

        for message in snapshot.messages:
            message_id = getattr(message, "id", None)
            restate(self.thread_rows.get(message_id, []))
            if getattr(message, "role", None) == "assistant" and self.holds(message_id):
                for row_id, line in self.shown.get(message_id, []):
                    if row_id not in present:
                        present.add(row_id)
                        messages.append(ReasoningMessage(id=row_id, role="reasoning", content=line))
                said = self.spoken.get(message_id) or self.own.get(message_id, "")
                message = message.model_copy(update={"content": said})
            messages.append(message)
        # Rows whose message the snapshot no longer holds, and rows at the thread's end.
        for anchor, rows in self.thread_rows.items():
            if anchor is None or anchor not in present:
                restate(rows)
        return snapshot.model_copy(update={"messages": messages})

    def _end(self, step: _Step) -> list[tuple[str, str]]:
        """The line held, said as a progress line (or dropped), and gone from the step."""
        text, marked = step.held, step.marked
        step.held, step.block, step.marked = "", None, False
        if not text.strip():
            return []
        if not is_progress_line(text):
            # Its size only, never its words.
            logger.warning(
                json.dumps({"type": "progress-update-dropped", "where": "engine", "chars": len(text)})
            )
            return []
        line = text.strip()
        if marked:
            # How often a model marks its lines is read from this: its size only, never its words.
            logger.info(json.dumps({"type": "working-line-shown-as-progress", "chars": len(line)}))
        said = (str(uuid.uuid4()), line)
        step.shown.append(said)
        return [said]

"""A progress update the model wrote as a thinking block reaches the person as a line of text.

Between tool calls, Claude Opus 5.5, Sonnet 5.5, the Fable 5 models and the Mythos 5 models can
write a progress update: "a note on what the model just found and what it's about to do next,
written for the person watching the agent rather than as reasoning". It comes back as a `thinking`
block of its own, just before the `tool_use` it introduces, and its text is empty unless the
request asks for `thinking.display: "updates"` (beta `thinking-display-updates-2026-08-18`).
Under that display "any `thinking` block with non-empty text is a progress update, so render those
and nothing else" (https://platform.claude.com/docs/en/build-with-claude/thinking#progress-updates;
Prompting Claude Opus 5.5, "User-facing progress updates": "a client that renders only `text`
blocks can look silent during a long agentic turn").

Claude Code asks for it itself. The Claude Code this harness ships (2.1.325, in claude-agent-sdk
0.2.182) sends `thinking: {"type": "adaptive", "display": "updates"}` and that beta on every main
request to these models, measured on the wire through a pass-through proxy on Opus 5.5, Sonnet 5.5
and Fable 5.2, straight to the API and behind a base URL alike. So the harness asks for nothing; it
only has to show what comes back. Upstream `ag-ui-claude-sdk` streams every `thinking_delta` as
AG-UI reasoning, which OpenBot does not show as a reply, so a progress update the model wrote that
way was lost and the person saw nothing between steps.

Here, on those models only, a thinking block whose text is not empty is passed upstream as a text
block in the same place, so it reaches the transcript as the Bot's own words before the call it
introduces, the way a progress line written as text always has. A thinking block that stays empty
(reasoning, or an update with nothing to show) is passed on as it was. On any other model a
thinking block with text is reasoning (Opus 4.6 and Sonnet 4.6 summarize theirs by default), and is
passed on as it was. Only the copy handed to upstream changes: Claude Code keeps the block, its
signature intact, in the history it sends back to the model.
"""

import re
from dataclasses import replace

from claude_agent_sdk import AssistantMessage, TextBlock, ThinkingBlock
from claude_agent_sdk.types import StreamEvent

# The models that write progress updates between tool calls (thinking#progress-updates), by their
# API ids: claude-opus-5-5, claude-sonnet-5-5, claude-fable-5, claude-fable-5-1, claude-fable-5-2,
# claude-mythos-5, claude-mythos-5-1, claude-mythos-5-2. A dated id and Claude Code's `[1m]` suffix
# name the same model.
_WRITES_UPDATES = re.compile(
    r"claude-(?:opus-5-5|sonnet-5-5|fable-5(?:-[12])?|mythos-5(?:-[12])?)(?:-\d{8})?(?:\[1m\])?"
)

# Between two parts of one message that read as separate lines: upstream joins every text block of
# a message into one, with nothing between them.
_BREAK = "\n\n"


def writes_progress_updates(model):
    """Whether `model` is one that writes progress updates between tool calls.

    Tolerant of how a model is named on its way here: a provider prefix (`anthropic/…`,
    `anthropic:…`), a gateway's dotted version (`claude-opus-5.5`) and any case.
    """
    if not isinstance(model, str):
        return False
    name = model.strip().lower().rsplit("/", 1)[-1].rsplit(":", 1)[-1]
    name = re.sub(r"(?<=\d)\.(?=\d)", "-", name)
    return _WRITES_UPDATES.fullmatch(name) is not None


class ProgressLines:
    """Passes each SDK message on, with a progress update in a thinking block turned into text.

    `chosen_model` returns the model the server chose for the run; the model that answered, named
    in each streamed message's `message_start`, is preferred where Claude Code passes it on.
    """

    def __init__(self, chosen_model):
        self._chosen_model = chosen_model
        self._on = False
        # This message's thinking blocks not yet known to carry text, by index, with their events.
        self._held = {}
        # Its thinking blocks passed on as text, and whether anything has been said in it yet.
        self._spoken = set()
        self._said = False
        self._after_update = False

    def feed(self, message):
        if getattr(message, "parent_tool_use_id", None):
            return [message]
        if isinstance(message, StreamEvent):
            return self._event(message)
        if isinstance(message, AssistantMessage) and self._enabled(message.model):
            return [self._as_text(message)]
        return [message]

    def _enabled(self, model=None):
        return writes_progress_updates(model) or writes_progress_updates(self._chosen_model())

    def _as_text(self, message):
        if not any(isinstance(block, ThinkingBlock) and block.thinking for block in message.content):
            return message
        return replace(
            message,
            content=[
                TextBlock(text=block.thinking)
                if isinstance(block, ThinkingBlock) and block.thinking
                else block
                for block in message.content
            ],
        )

    def _event(self, message):
        event = message.event
        kind = event.get("type")
        if kind == "message_start":
            answered = (event.get("message") or {}).get("model")
            self._on = self._enabled(answered)
            self._held, self._spoken = {}, set()
            self._said = self._after_update = False
            return [message]
        if not self._on:
            return [message]
        index = event.get("index")
        if kind == "content_block_start":
            block = event.get("content_block") or {}
            if block.get("type") == "thinking" and not block.get("thinking"):
                self._held[index] = [message]
                return []
            return [message]
        if kind == "content_block_delta":
            delta = event.get("delta") or {}
            if index in self._held:
                if delta.get("type") == "thinking_delta" and delta.get("thinking"):
                    self._held.pop(index)
                    return self._speak(message, index, delta["thinking"])
                self._held[index].append(message)
                return []
            if index in self._spoken:
                if delta.get("type") != "thinking_delta" or not delta.get("thinking"):
                    return []  # Its signature stays with Claude Code.
                return [self._text_delta(message, index, delta["thinking"])]
            if delta.get("type") == "text_delta" and delta.get("text"):
                self._said = True
                if self._after_update:
                    self._after_update = False
                    return [self._text_delta(message, index, _BREAK + delta["text"])]
            return [message]
        if kind == "content_block_stop" and index in self._held:
            # It never carried text: a reasoning block, or an update with nothing to show.
            return [*self._held.pop(index), message]
        return [message]

    def _speak(self, message, index, text):
        start = self._stream(
            message, {"type": "content_block_start", "index": index, "content_block": {"type": "text", "text": ""}}
        )
        if self._said:
            text = _BREAK + text
        self._spoken.add(index)
        self._said = self._after_update = True
        return [start, self._text_delta(message, index, text)]

    def _text_delta(self, message, index, text):
        return self._stream(
            message,
            {"type": "content_block_delta", "index": index, "delta": {"type": "text_delta", "text": text}},
        )

    @staticmethod
    def _stream(message, event):
        return StreamEvent(
            uuid=message.uuid,
            session_id=message.session_id,
            event=event,
            parent_tool_use_id=message.parent_tool_use_id,
        )

"""A progress update the model wrote as a thinking block reaches the person as a status line.

Between tool calls, Claude Opus 5.5, Sonnet 5.5, the Fable 5 models and the Mythos 5 models can
write a progress update: "a note on what the model just found and what it's about to do next,
written for the person watching the agent rather than as reasoning". It comes back as a `thinking`
block of its own, just before the `tool_use` it introduces, and its text is empty unless the
request asks for `thinking.display: "updates"` (beta `thinking-display-updates-2026-08-18`).
Under that display "any `thinking` block with non-empty text is a progress update, so render those
and nothing else" (https://platform.claude.com/docs/en/build-with-claude/thinking#progress-updates).

Claude Code asks for it itself. The Claude Code this harness ships (2.1.325, in claude-agent-sdk
0.2.182) sends `thinking: {"type": "adaptive", "display": "updates"}` and that beta on every main
request to these models, measured on the wire through a pass-through proxy on Opus 5.5, Sonnet 5.5
and Fable 5.2, straight to the API and behind a base URL alike. So the harness asks for nothing; it
only has to show what comes back. Upstream `ag-ui-claude-sdk` streams every `thinking_delta` as AG-UI
reasoning, and that is where a progress update belongs: OpenBot's apps draw reasoning text as a
status line in the turn's fold, never as the Bot's answer, for every Bot that sends it.

IT USED TO BE TURNED INTO TEXT, the Bot's own words before the call. FOUND IN DOGFOODING, 16 Dec
2026: an update's text is a summary written by a model other than the Bot's, and once that model
declined to summarize ("The narration you've sent is ... I'll leave it at that rather than invent a
rewrite."); said as the Bot's words, it stood in the conversation as its answer. So on those models
each thinking block is now held until it ends and passed on as it came, as reasoning, unless its text
is not a progress line (shared/progress_update.py, the rule every engine reads): then its text is
taken out of the copy handed upstream, and nothing is shown. Claude Code keeps the block, its
signature intact, in the history it sends back to the model. On any other model a thinking block is
passed on as it came.
"""

import logging
import re
import sys
from dataclasses import replace
from pathlib import Path

from claude_agent_sdk import AssistantMessage, ThinkingBlock
from claude_agent_sdk.types import StreamEvent

# The modules every Python harness shares: beside this harness in the repository, at /shared in the
# image the Dockerfile builds.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from progress_update import is_progress_line  # noqa: E402

log = logging.getLogger(__name__)

# The models that write progress updates between tool calls (thinking#progress-updates), by their
# API ids: claude-opus-5-5, claude-opus-5-6, claude-sonnet-5-5, claude-sonnet-5-6, claude-fable-5,
# claude-fable-5-1, claude-fable-5-2, claude-mythos-5, claude-mythos-5-1, claude-mythos-5-2. A dated
# id and Claude Code's `[1m]` suffix name the same model.
_WRITES_UPDATES = re.compile(
    r"claude-(?:opus-5-[56]|sonnet-5-[56]|fable-5(?:-[12])?|mythos-5(?:-[12])?)(?:-\d{8})?(?:\[1m\])?"
)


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


def _shown(text):
    """Whether a thinking block's text is shown: none to show, or a progress line."""
    return not text.strip() or is_progress_line(text)


class ProgressLines:
    """Passes each SDK message on, a progress update that isn't a progress line with its text taken out.

    `chosen_model` returns the model the server chose for the run; the model that answered, named
    in each streamed message's `message_start`, is preferred where Claude Code passes it on.
    """

    def __init__(self, chosen_model):
        self._chosen_model = chosen_model
        self._on = False
        # This message's thinking blocks, by index, held until they end: their events, and their text.
        self._held = {}

    def feed(self, message):
        if getattr(message, "parent_tool_use_id", None):
            return [message]
        if isinstance(message, StreamEvent):
            return self._event(message)
        if isinstance(message, AssistantMessage) and self._enabled(message.model):
            return [self._kept(message)]
        return [message]

    def _enabled(self, model=None):
        return writes_progress_updates(model) or writes_progress_updates(self._chosen_model())

    @staticmethod
    def _kept(message):
        if all(_shown(block.thinking) for block in message.content if isinstance(block, ThinkingBlock)):
            return message
        return replace(
            message,
            content=[
                replace(block, thinking="")
                if isinstance(block, ThinkingBlock) and not _shown(block.thinking)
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
            self._held = {}
            return [message]
        if not self._on:
            return [message]
        index = event.get("index")
        if kind == "content_block_start":
            block = event.get("content_block") or {}
            if block.get("type") == "thinking":
                self._held[index] = {"events": [message], "text": block.get("thinking") or ""}
                return []
            return [message]
        if kind == "content_block_delta" and index in self._held:
            held = self._held[index]
            held["events"].append(message)
            delta = event.get("delta") or {}
            if delta.get("type") == "thinking_delta":
                held["text"] += delta.get("thinking") or ""
            return []
        if kind == "content_block_stop" and index in self._held:
            held = self._held.pop(index)
            if _shown(held["text"]):
                return [*held["events"], message]
            log.warning("progress update dropped: %d chars that are not a progress line", len(held["text"]))
            return [*[sent for sent in held["events"] if not _carries_text(sent)], message]
        return [message]


def _carries_text(message):
    delta = message.event.get("delta") or {}
    return message.event.get("type") == "content_block_delta" and delta.get("type") == "thinking_delta" and bool(
        delta.get("thinking")
    )

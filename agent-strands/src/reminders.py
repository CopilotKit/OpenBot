"""A word now and then on a long job, as a Strands hook.

The rule is `shared/progress_reminder.py`: after five tool steps in a row that say nothing to the
person, the next model call is sent a short reminder to say a line, right after the fifth step's
results, once per silent stretch.

It goes in through the same seam as the conversation rows in `strands_system_prompt.py`, and as the library
adds AG-UI context: a hook on `BeforeModelCallEvent` adds it to the turns the model is about to be
sent, and one on `AfterModelCallEvent` takes it out again. So it is in each model call and nowhere
else: not in the history the library keeps, the snapshots it sends the browser or what Intelligence
stores. Each run replays the whole thread, so the reminders are worked out from it on every call and
land in the same places.

IN THE PERSON'S TURN, SAID TO BE THE APP'S. Strands has no system role in a conversation, only the
one system prompt, so the reminder is a note in the turn that carries the step's results, worded as
the app's and not the person's. The LiteLLM formatter sends a turn's tool results first and its
text after them, so the note lands right after the results for every provider.
"""

from __future__ import annotations

from typing import Any

from strands.hooks import AfterModelCallEvent, BeforeModelCallEvent

from progress_reminder import (
    CALLED,
    OTHER,
    PERSON,
    QUIET,
    REMINDER_IN_TURN,
    RESULT,
    SAID,
    reminder_places,
)
from strands_system_prompt import _merge, _undo

# Where the reminders a model call added are kept until it ends, on the per-thread agent.
_APPLIED = "_openbot_progress_reminders_applied"


def _blocks(message: Any) -> list:
    content = message.get("content") if isinstance(message, dict) else None
    return [block for block in content if isinstance(block, dict)] if isinstance(content, list) else []


def kind(message: Any) -> str:
    """What a Strands message is, for the rule: words for the person are text, never reasoning."""
    role = message.get("role") if isinstance(message, dict) else None
    blocks = _blocks(message)
    said = any(isinstance(block.get("text"), str) and block["text"].strip() for block in blocks)
    if role == "assistant":
        if said:
            return SAID
        if any("toolUse" in block for block in blocks):
            return CALLED
        return QUIET
    if role == "user":
        if not said and any("toolResult" in block for block in blocks):
            return RESULT
        return PERSON
    return OTHER


def reminder_turns(messages: list) -> list[dict]:
    """The turns of results each followed by a reminder."""
    return [messages[index] for index in reminder_places([kind(message) for message in messages])]


def _restore(agent: Any) -> None:
    for mutation in reversed(agent.__dict__.pop(_APPLIED, None) or []):
        _undo(mutation)


class ProgressReminder:
    """Reminds the model to say a line after a stretch of silent steps, in each model call only."""

    def register_hooks(self, registry: Any, **_kwargs: Any) -> None:
        registry.add_callback(BeforeModelCallEvent, self._before_model_call)
        registry.add_callback(AfterModelCallEvent, self._after_model_call)

    def _before_model_call(self, event: BeforeModelCallEvent) -> None:
        # Whatever a call that never reached its end left behind first, so it is never said twice.
        _restore(event.agent)
        mutations = [
            _merge(turn, REMINDER_IN_TURN, "append") for turn in reminder_turns(event.agent.messages)
        ]
        if mutations:
            event.agent.__dict__[_APPLIED] = mutations

    def _after_model_call(self, event: AfterModelCallEvent) -> None:
        _restore(event.agent)

"""A word now and then on a long job, as a Pydantic AI capability.

The rule is `shared/progress_reminder.py`: after five tool steps in a row that say nothing to the
person, the next model call is sent a short reminder to say a line, right after the fifth step's
results, once per silent stretch.

Pydantic AI's `prepare_model_request` hook is where it goes in: it runs before every model call,
with the serving model known, and what it changes reaches that call only. The run's history, its
AG-UI events and the thread the person sees never carry the reminder, and since each run carries
the whole thread, the reminders are worked out from it on every call and land in the same places.

The reminder is a system prompt part in the request that holds the step's results, and Pydantic AI
sends it each model the way that model takes a system message mid-conversation: a system entry
where it has one, and otherwise a `<system>` block in that turn, which the framework announces to
the model as the app's, never the person's (`supports_inline_system_prompts` and
`needs_sealed_system_blocks` in its model profiles, measured per model by the framework).
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from typing import Any

from pydantic_ai.capabilities import AbstractCapability
from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    RetryPromptPart,
    SystemPromptPart,
    TextPart,
    ToolCallPart,
    ToolReturnPart,
    UserPromptPart,
)
from pydantic_ai.models import ModelRequestContext
from pydantic_ai.tools import RunContext

from progress_reminder import (
    CALLED,
    OTHER,
    PERSON,
    QUIET,
    REMINDER,
    RESULT,
    SAID,
    reminder_places,
)


def kind(message: ModelMessage) -> str:
    """What a message is, for the rule: words for the person are text, never thinking."""
    if isinstance(message, ModelResponse):
        if any(isinstance(part, TextPart) and part.content.strip() for part in message.parts):
            return SAID
        if any(isinstance(part, ToolCallPart) for part in message.parts):
            return CALLED
        return QUIET
    if any(isinstance(part, UserPromptPart) for part in message.parts):
        return PERSON
    if any(isinstance(part, (ToolReturnPart, RetryPromptPart)) for part in message.parts):
        return RESULT
    return OTHER


def with_reminders(messages: list[ModelMessage]) -> list[ModelMessage]:
    """`messages` with the reminder after the results of each step that ended a silent stretch.

    A new request in place of each one that gets it, so the history's own messages are untouched.
    """
    places = set(reminder_places([kind(message) for message in messages]))
    if not places:
        return messages
    sent: list[ModelMessage] = []
    for index, message in enumerate(messages):
        if index in places and isinstance(message, ModelRequest):
            message = replace(message, parts=[*message.parts, SystemPromptPart(content=REMINDER)])
        sent.append(message)
    return sent


@dataclass
class ProgressReminder(AbstractCapability[Any]):
    """Reminds the model to say a line after a stretch of silent steps, in that call only."""

    async def prepare_model_request(
        self, ctx: RunContext[Any], request_context: ModelRequestContext
    ) -> ModelRequestContext:
        # Assigning the list changes this call only; the history's own messages are not touched.
        request_context.messages = with_reminders(list(request_context.messages))
        return request_context

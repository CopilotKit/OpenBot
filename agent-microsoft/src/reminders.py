"""A word now and then on a long job, as Agent Framework chat middleware.

The rule is `shared/progress_reminder.py`: after five tool steps in a row that say nothing to the
person, the next model call is sent a short reminder to say a line, right after the fifth step's
results, once per silent stretch.

Agent Framework runs chat middleware around every model call, and a middleware that gives the call
a new message list changes that call only. So the reminder is in what the model is sent and nowhere
else: not in the run's events, its snapshot or the thread the person sees. Each run carries the
whole thread, so the reminders are worked out from it on every call and land in the same places.

IN THE FORM THE MODEL'S CLIENT SENDS. A system message for OpenAI's own models, which take one
anywhere in the thread. Anthropic's client here has no system message mid-thread: it sends any
system message after the first as the person's own turn, so Claude is sent the reminder as a note in
the person's turn that says it is the app's, not the person's. So is any other model behind an
OpenAI-compatible endpoint.
"""

from __future__ import annotations

from typing import Awaitable, Callable, Sequence

from agent_framework import ChatContext, ChatMiddleware, Message

from progress_reminder import (
    CALLED,
    OTHER,
    PERSON,
    QUIET,
    REMINDER,
    REMINDER_IN_TURN,
    RESULT,
    SAID,
    is_openai_model,
    reminder_places,
)

SYSTEM = "system"
TURN = "turn"


def form_for(provider: str, model: str) -> str:
    """How this Bot's model is sent the reminder: `system` or `turn`."""
    return SYSTEM if provider != "anthropic" and is_openai_model(model) else TURN


def kind(message: Message) -> str:
    """What a message is, for the rule: words for the person are text, never reasoning."""
    if message.role == "user":
        return PERSON
    if message.role == "tool":
        return RESULT
    if message.role != "assistant":
        return OTHER
    if any(content.type == "text" and (content.text or "").strip() for content in message.contents):
        return SAID
    if any(content.type == "function_call" for content in message.contents):
        return CALLED
    return QUIET


def with_reminders(messages: Sequence[Message], form: str) -> list[Message]:
    """A new list: `messages` with the reminder after the results of each step that ended a silent
    stretch."""
    places = set(reminder_places([kind(message) for message in messages]))
    sent: list[Message] = []
    for index, message in enumerate(messages):
        sent.append(message)
        if index in places:
            sent.append(
                Message(role="system", contents=[REMINDER])
                if form == SYSTEM
                else Message(role="user", contents=[REMINDER_IN_TURN])
            )
    return sent


class ProgressReminder(ChatMiddleware):
    """Reminds the model to say a line after a stretch of silent steps, in that call only."""

    def __init__(self, form: str) -> None:
        self.form = form

    async def process(self, context: ChatContext, call_next: Callable[[], Awaitable[None]]) -> None:
        context.messages = with_reminders(context.messages, self.form)
        await call_next()

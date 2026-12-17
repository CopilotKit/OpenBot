"""A word now and then on a long job: the reminder AG2 adds after a stretch of silent steps.

Measured live, Claude Sonnet 5.5 on this Bot wrote one or two lines on a 30-step job. After five
silent tool steps in a row, the next model call is sent a short reminder to say a line, right after
the latest results; one per silent stretch, none on a short job (the rule and its source are in
shared/progress_reminder.py).

It is AG2 middleware on the model call (`on_llm_call`), the hook AG2's own HistoryLimiter trims
history in: what it hands on is only what that one call sends. The run's history, the events it
streams and the thread the person sees never carry the reminder. AG2 rebuilds the history from the
thread on every run, so the places are worked out from it on every call and never move.

IN THE PERSON'S TURN, for every model, saying it comes from the app. AG2's events have no system
message inside a conversation: a system or developer message becomes the prompt, at the top, and
every request in the history is the person's. So the reminder is a request of its own after the
tool results, which Anthropic's and OpenAI's APIs both take after a tool result.
"""

from collections.abc import Sequence

from ag2.events import (
    BaseEvent,
    ModelRequest,
    ModelResponse,
    TextInput,
    ToolResultEvent,
    ToolResultsEvent,
)
from ag2.middleware import BaseMiddleware, LLMCall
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


def _kind(event: BaseEvent) -> str:
    """What one event of a model call's history is, for the reminder rule."""
    if isinstance(event, ModelResponse):
        if (event.content or "").strip():
            return SAID
        return CALLED if event.tool_calls.calls else QUIET
    if isinstance(event, (ToolResultsEvent, ToolResultEvent)):
        return RESULT
    # A run that carries tool results asks with an empty request: nobody said anything.
    if isinstance(event, ModelRequest) and event.parts:
        return PERSON
    return OTHER


def with_reminders(events: Sequence[BaseEvent]) -> list[BaseEvent]:
    """The history one model call is sent, with a reminder after each silent stretch."""
    # Only ever after results: a call AG2 never answered gets no reminder after it.
    after = set(reminder_places([_kind(event) for event in events], only_after_results=True))
    sent: list[BaseEvent] = []
    for index, event in enumerate(events):
        sent.append(event)
        if index in after:
            sent.append(ModelRequest([TextInput(REMINDER_IN_TURN)]))
    return sent


class ProgressReminder(BaseMiddleware):
    """Sends the model the reminder after five silent tool steps in a row."""

    async def on_llm_call(self, call_next: LLMCall, events, context) -> ModelResponse:
        return await call_next(with_reminders(events), context)

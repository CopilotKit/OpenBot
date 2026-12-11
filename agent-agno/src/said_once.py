"""Each line the Bot says reaches the person once.

When a run pauses on a client tool, Agno's AG-UI stream ends with a new assistant message holding
the paused calls, and with the run's text as that message's words
(`agno/os/interfaces/agui/handlers.py`, `on_run_completed`). That text has already streamed, as it
came, in the message the model's step opened. So every line the model said alongside a tool call
reached the person twice, as two messages: on a long job, every progress line was doubled.

Instead the paused calls go on the message the step already streamed, as Agno does for a call it
runs itself (`on_tool_call_started`), and no second copy of the words is sent. `process_completion`
looks `on_run_completed` up in its module on every run, which is the seam `install` replaces;
`agent-agno/tests/test_said_once.py` fails if an Agno upgrade moves it.
"""

import dataclasses

from ag_ui.core import EventType
from agno.os.interfaces.agui import handlers
from agno.run.agent import RunPausedEvent
from agno.run.team import RunPausedEvent as TeamRunPausedEvent

_agno_on_run_completed = handlers.on_run_completed


def on_run_completed(chunk, state):
    streamed = state.text_message_id
    if not isinstance(chunk, (RunPausedEvent, TeamRunPausedEvent)) or not streamed:
        return _agno_on_run_completed(chunk, state)
    events = _agno_on_run_completed(dataclasses.replace(chunk, content=None), state)
    # The message Agno made for the paused calls: the only one it starts here.
    made = next((e.message_id for e in events if e.type == EventType.TEXT_MESSAGE_START), None)
    kept = []
    for event in events:
        if event.type in (EventType.TEXT_MESSAGE_START, EventType.TEXT_MESSAGE_END):
            if event.message_id == made:
                continue
        if event.type == EventType.TOOL_CALL_START and event.parent_message_id == made:
            event = event.model_copy(update={"parent_message_id": streamed})
        kept.append(event)
    return kept


def install() -> None:
    handlers.on_run_completed = on_run_completed

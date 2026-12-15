"""What the model is sent on each call: each step with only the words the model said, and a
reminder to say a line on a long job.

NO WORDS IS NONE. Agno's LiteLLM client writes a message with no words as "" (`_format_messages`,
`agno/models/litellm/chat.py`), and LiteLLM sends Claude an assistant turn of "" as "[System: Empty
message content sanitised to satisfy protocol]", as though the model had said it. Claude Sonnet 5.5
then copied it from its own history and said it to the person, live, 4 to 9 times on a 30-step job,
and each copy, being a line, started the reminder's count again. So each call is sent through the
rule every LiteLLM Bot shares (`shared/empty_turns.py`): a step that only called a tool goes as just
that call, a message with neither words nor calls is not sent at all (Agno's AG-UI stream left one
before each call, and LiteLLM fills it the same way), and the placeholder in threads from before is
sent as nothing, so the model is not taught it again.

A WORD NOW AND THEN ON A LONG JOB. After five silent tool steps in a row, the next model call is
sent a short reminder to say a line, right after the latest results (`shared/progress_reminder.py`).
It reads the messages as sent here, so the placeholder never counts as a line.

Only what each call sends changes: Agno's run messages, its events and the thread the person sees
are left as they were.
"""

from __future__ import annotations

from typing import Any

from empty_turns import without_empty_turns
from progress_reminder import with_litellm_reminders


def as_sent(messages: list[dict[str, Any]], model_id: str) -> list[dict[str, Any]]:
    """What one LiteLLM call is sent. A new list; the messages given are left as they were."""
    return with_litellm_reminders(without_empty_turns(messages), model_id)

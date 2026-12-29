"""What the model is sent on each call: each step with only the words the model said.

NO WORDS IS NONE. Agno's LiteLLM client writes a message with no words as "" (`_format_messages`,
`agno/models/litellm/chat.py`), and LiteLLM sends Claude an assistant turn of "" as "[System: Empty
message content sanitised to satisfy protocol]", as though the model had said it. Claude Sonnet 5.5
then copied it from its own history and said it to the person, live, 4 to 9 times on a 30-step job.
So each call is sent through the rule every LiteLLM Bot shares (`shared/empty_turns.py`): a step
that only called a tool goes as just that call, a message with neither words nor calls is not sent
at all (Agno's AG-UI stream left one before each call, and LiteLLM fills it the same way), and the
placeholder in threads from before is sent as nothing, so the model is not taught it again.

Progress reminders on a long job come from OpenBot's server, in the person's turn, like any AG-UI
Bot's: nothing is added here.

Only what each call sends changes: Agno's run messages, its events and the thread the person sees
are left as they were.
"""

from __future__ import annotations

from typing import Any

from empty_turns import without_empty_turns


def as_sent(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """What one LiteLLM call is sent. A new list; the messages given are left as they were."""
    return without_empty_turns(messages)

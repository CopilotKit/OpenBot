"""What the model is sent on each call: each step with only the words the model said, and a
reminder to say a line on a long job.

NO WORDS IS NONE. Agno's LiteLLM client writes a message with no words as "" (`_format_messages`,
`agno/models/litellm/chat.py`), and LiteLLM sends Claude an assistant turn of "" as "[System: Empty
message content sanitised to satisfy protocol]", as though the model had said it. Claude Sonnet 5.5
then copied it from its own history and said it to the person, live, 4 to 9 times on a 30-step job,
and each copy, being a line, started the reminder's count again. So a step that only called a tool
goes as just that call (`None`, which is sent as no words), a message with neither words nor calls
is not sent at all (Agno's AG-UI stream left one before each call, and LiteLLM fills it the same
way), and the placeholder in threads from before is sent as nothing, so the model is not taught it
again. The LlamaIndex Bot sends its steps the same way (`agent-llamaindex/src/sent.py`).

A WORD NOW AND THEN ON A LONG JOB. After five silent tool steps in a row, the next model call is
sent a short reminder to say a line, right after the latest results (`shared/progress_reminder.py`).
It reads the messages as sent here, so the placeholder never counts as a line.

Only what each call sends changes: Agno's run messages, its events and the thread the person sees
are left as they were.
"""

from __future__ import annotations

from typing import Any

from progress_reminder import with_litellm_reminders

# What LiteLLM writes in place of an empty turn it sends Claude (BerriAI/litellm#24498).
SANITISED = "[System: Empty message content sanitised to satisfy protocol]"


def _without_placeholder(content: Any) -> Any:
    if isinstance(content, str):
        return content.replace(SANITISED, "").strip()
    if isinstance(content, list):
        return [
            {**part, "text": part["text"].replace(SANITISED, "").strip()}
            if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str)
            else part
            for part in content
            if not (
                isinstance(part, dict)
                and part.get("type") == "text"
                and not str(part.get("text") or "").replace(SANITISED, "").strip()
            )
        ]
    return content


def _step(message: dict[str, Any]) -> dict[str, Any] | None:
    if message.get("role") != "assistant":
        return message
    content = _without_placeholder(message.get("content"))
    if not content:
        if not message.get("tool_calls"):
            return None
        content = None
    return {**message, "content": content}


def as_sent(messages: list[dict[str, Any]], model_id: str) -> list[dict[str, Any]]:
    """What one LiteLLM call is sent. A new list; the messages given are left as they were."""
    sent = [step for step in (_step(message) for message in messages) if step is not None]
    return with_litellm_reminders(sent, model_id)

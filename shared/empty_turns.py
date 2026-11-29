"""No words is no words: how every Bot that calls its model through LiteLLM sends the model's own
earlier steps.

THE PLACEHOLDER. LiteLLM sends Claude every user or assistant turn with empty text (`""`, or a text
part of `""`) as "[System: Empty message content sanitised to satisfy protocol]"
(`_sanitize_empty_text_content` in `litellm/litellm_core_utils/prompt_templates/factory.py`,
BerriAI/litellm#24498), since the Messages API refuses empty text. In an assistant turn that reads
as though the model had said it. Claude Sonnet 5.5 then copied it from its own history and said it
to the person, live, several times on a 30-step job, and each copy, being a line, started the
progress reminder's count again (`progress_reminder.py`).

THE RULE, the same for every LiteLLM Bot. In what one model call is sent:

- a step that only called a tool goes as just that call: its content is `None`, which LiteLLM sends
  as no words at all;
- a message of the model's with neither words nor calls is left out;
- the placeholder in a thread from before is taken out, so the model is not taught it again, and a
  step left with no words by that goes as above.

Only the model's own messages change, and only in what is sent: the Bot's thread, its events and
the thread the person sees are left as they were. Each Bot applies it where it hands LiteLLM its
chat messages, before the progress reminder is placed, so the placeholder never counts as a line.
The LlamaIndex Bot, whose messages are LlamaIndex's own, reads each step's words through `words`.
"""

from __future__ import annotations

from typing import Any

# What LiteLLM writes in place of an empty turn it sends Claude.
SANITISED = "[System: Empty message content sanitised to satisfy protocol]"


def _empty_text_part(part: Any) -> bool:
    return (
        isinstance(part, dict)
        and part.get("type") == "text"
        and not str(part.get("text") or "").replace(SANITISED, "").strip()
    )


def words(content: Any) -> Any:
    """`content` without the placeholder, or `None` when it holds no words.

    A string comes back stripped; a list of parts comes back without its empty text parts, and with
    the placeholder taken out of the rest. Anything else (`None`) is no words.
    """
    if isinstance(content, str):
        text = content.replace(SANITISED, "").strip()
        return text or None
    if isinstance(content, list):
        parts = [
            {**part, "text": part["text"].replace(SANITISED, "").strip()}
            if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str)
            else part
            for part in content
            if not _empty_text_part(part)
        ]
        return parts or None
    return None


def step(message: dict[str, Any]) -> dict[str, Any] | None:
    """One LiteLLM chat message as it is sent, or `None` when it is not sent at all."""
    if message.get("role") != "assistant":
        return message
    content = words(message.get("content"))
    if content is None and not message.get("tool_calls"):
        return None
    return {**message, "content": content}


def without_empty_turns(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """What one LiteLLM call is sent. A new list; the messages given are left as they were."""
    return [sent for sent in (step(message) for message in messages) if sent is not None]

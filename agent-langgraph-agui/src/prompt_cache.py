"""Anthropic's prompt cache, for this Bot's Claude runs.

Every model call of a turn sends the same tools, the same instructions and a conversation that only
grows. Anthropic reads a prompt's prefix back from its cache, at a tenth of the input price, only
where the request marks where the prefix ends (`cache_control`); nothing on the way adds a mark
(OpenBot's model gateway passes the body through as it came), so before this every step was billed
in full.

WHERE THE MARKS GO, as Anthropic lays them out for an agent loop
(https://platform.claude.com/docs/en/build-with-claude/prompt-caching):
- The last tool. Tools lead the prefix and are the same on every step of a turn.
- The system prompt: the server's instructions, which are the same from run to run.
- The conversation, by the request's own top-level `cache_control`: Anthropic marks the last block
  it can and moves the mark on as the conversation grows, so each step reads what the step before
  it wrote. Three of the four marks a request may carry.

Five minutes, the default: the steps of a turn start well inside that.

A proxy in front of Claude that refuses the field is remembered for the life of the process and
asked again without it, as one that refuses a mid-thread system message is (progress_reminder.py).
"""

from __future__ import annotations

import re

EPHEMERAL = {"type": "ephemeral"}

# The addresses that refused a cache mark, kept for the life of the process.
_refused: set[str] = set()


def _address(model) -> str:
    return str(getattr(model, "anthropic_api_url", None) or "https://api.anthropic.com").rstrip("/")


def caches_prompt(model) -> bool:
    """Whether this model's requests carry the cache marks: Claude, at an address that took them."""
    try:
        from langchain_anthropic import ChatAnthropic
    except ImportError:
        return False
    return isinstance(model, ChatAnthropic) and _address(model) not in _refused


def stop_prompt_cache(model) -> None:
    """Send this model's address no marks again, for the life of the process."""
    _refused.add(_address(model))


def refuses_prompt_cache(error: BaseException) -> bool:
    """A proxy in front of Claude that does not take a cache mark: a 4xx naming it."""
    seen = set()
    while error is not None and id(error) not in seen:
        seen.add(id(error))
        status = getattr(error, "status_code", None)
        if isinstance(status, int) and status < 500:
            body = getattr(error, "body", None)
            words = f"{error} {body if isinstance(body, (str, dict)) else ''}"
            if re.search(r"cache[_-]control", words, re.IGNORECASE):
                return True
        error = error.__cause__
    return False


def cached_tools(tools) -> list[dict]:
    """The run's tools in Anthropic's own shape, the last one marked as the end of the tools."""
    return [
        {
            "name": tool.name,
            "description": tool.description or "",
            "input_schema": tool.parameters or {"type": "object", "properties": {}},
            **({"cache_control": dict(EPHEMERAL)} if index == len(tools) - 1 else {}),
        }
        for index, tool in enumerate(tools)
    ]


def with_cached_instructions(messages):
    """The messages with the last of the system turns that lead them marked as their end.

    Only the system turns at the very top are the instructions; the rest is the conversation, which
    the top-level mark covers. An empty prompt can't carry the mark (the API refuses it).
    """
    from langchain_core.messages import SystemMessage

    leading = 0
    while leading < len(messages) and isinstance(messages[leading], SystemMessage):
        leading += 1
    if leading == 0:
        return list(messages)
    last = messages[leading - 1]
    content = last.content
    if isinstance(content, str):
        if not content.strip():
            return list(messages)
        blocks = [{"type": "text", "text": content, "cache_control": dict(EPHEMERAL)}]
    elif isinstance(content, list) and content and isinstance(content[-1], dict):
        blocks = [*content[:-1], {**content[-1], "cache_control": dict(EPHEMERAL)}]
    else:
        return list(messages)
    return [
        *messages[: leading - 1],
        last.model_copy(update={"content": blocks}),
        *messages[leading:],
    ]

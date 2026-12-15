"""What the model is sent on each call: the thread, with earlier steps as real tool calls and
results, and a reminder to say a line on a long job.

EARLIER STEPS AS THE TOOL CALLS AND RESULTS THEY WERE. Every step of a job is a run of its own, so
every run hands the model the whole thread back. The LlamaIndex AG-UI package
(`llama-index-protocols-ag-ui`, 0.7.0 and every release before it) reads that thread into
LlamaIndex's messages with each earlier tool call as `<tool_call><name>...</name></tool_call>`
text in the assistant's message, and each result as a plain message from the person. Live, Claude
Sonnet 5.5 on a 30-step job read two or three steps of that, then stopped calling tools and never
answered. Upstream: run-llama/llama_index issue 23500, fixed in pull request 23501, not released.

The package keeps what it needs to put them back: the assistant message holds the calls as they
arrived (`ag_ui_tool_calls`), and a result keeps its `tool_call_id`. So each call is sent as the
model's own tool call, in the shape LiteLLM sends one (`tool_calls`), and each result as a `tool`
message for that call, which LiteLLM turns into whatever the provider takes (`tool_use` and
`tool_result` for Claude). Only what the model is sent changes: the package's own messages, its
snapshot and the thread the person sees are left as they were. Drop this when a release of the
package sends them natively.

A WORD NOW AND THEN ON A LONG JOB. After five silent tool steps in a row, the next model call is
sent a short reminder to say a line, right after the latest results; one per silent stretch, reset
by a line from the model or the person. The rule, its words and its form for each model are every
Python Bot's (`shared/progress_reminder.py`), read here as the other LiteLLM Bots read it: every
chat message a step of its own. It is worked out from the thread on every call, so it lands in the
same place every time, and it is only ever in what the model is sent.
"""

from __future__ import annotations

import re
from typing import Any, Sequence

from empty_turns import SANITISED, words
from llama_index.core.llms import ChatMessage, MessageRole, TextBlock
from progress_reminder import (
    CALLED,
    OTHER,
    PERSON,
    QUIET,
    REMINDER,
    REMINDER_IN_TURN,
    RESULT,
    SAID,
    SYSTEM,
    litellm_reminder_form,
    reminder_places,
)

# The text the package writes each earlier call as, after the assistant's own words.
_CALL_AS_TEXT = re.compile(r"<tool_call>[\s\S]*?</tool_call>")


def _words(message: ChatMessage) -> str:
    return "".join(block.text for block in message.blocks if isinstance(block, TextBlock))


def _as_tool_call(call: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": call["id"],
        "type": "function",
        "function": {"name": call["name"], "arguments": call.get("arguments") or "{}"},
    }


def _native(message: ChatMessage) -> ChatMessage | None:
    """One message of the thread as the model should see it, or `None` when it is not sent."""
    kwargs = message.additional_kwargs
    if message.role == MessageRole.ASSISTANT and not kwargs.get("tool_calls"):
        # The step's own words, read as every LiteLLM Bot reads them (`shared/empty_turns.py`):
        # without LiteLLM's "[System: Empty message content sanitised to satisfy protocol]", and
        # `None` when there are none.
        text = _words(message)
        said = words(_CALL_AS_TEXT.sub("", text))
        calls = kwargs.get("ag_ui_tool_calls")
        if calls:
            sent: dict[str, Any] = {"tool_calls": [_as_tool_call(call) for call in calls]}
            if said is None:
                # A step that only called a tool goes as just that call. LlamaIndex's LiteLLM
                # client writes a message with no words as "" (and then lays these keys over the
                # message), and LiteLLM sends Claude a "" turn as the placeholder, as though the
                # model had said it. Claude Sonnet 5.5 then said it to the person, live, on 5 or 6
                # steps of a 30-step job. `None` is no words, and is sent as none.
                sent["content"] = None
            return ChatMessage(role=MessageRole.ASSISTANT, content=said, additional_kwargs=sent)
        if said is None and all(isinstance(block, TextBlock) for block in message.blocks):
            # Neither words nor calls: LiteLLM would send it as the placeholder.
            return None
        if said is not None and SANITISED in text:
            return ChatMessage(role=MessageRole.ASSISTANT, content=said, additional_kwargs=kwargs)
        return message
    if message.role == MessageRole.USER and kwargs.get("tool_call_id"):
        return ChatMessage(
            role=MessageRole.TOOL,
            content=_words(message),
            additional_kwargs={"tool_call_id": kwargs["tool_call_id"]},
        )
    return message


def _kind(message: ChatMessage) -> str:
    """What one message, as sent, is for the reminder rule."""
    if message.role == MessageRole.USER:
        return PERSON
    if message.role == MessageRole.TOOL:
        return RESULT
    if message.role != MessageRole.ASSISTANT:
        return OTHER
    if _words(message).strip():
        return SAID
    return CALLED if message.additional_kwargs.get("tool_calls") else QUIET


def as_sent(messages: Sequence[ChatMessage], model_id: str) -> list[ChatMessage]:
    """What one model call is sent. A new list; the messages given are left as they were."""
    sent = [native for native in (_native(message) for message in messages) if native is not None]
    places = set(reminder_places([_kind(message) for message in sent], join_steps=False))
    if not places:
        return sent
    system = litellm_reminder_form(model_id) == SYSTEM
    out: list[ChatMessage] = []
    for index, message in enumerate(sent):
        out.append(message)
        if index in places:
            out.append(
                ChatMessage(role=MessageRole.SYSTEM, content=REMINDER)
                if system
                else ChatMessage(role=MessageRole.USER, content=REMINDER_IN_TURN)
            )
    return out

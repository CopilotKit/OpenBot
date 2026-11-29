"""A word now and then on a long job, for the Bots that call their model through LiteLLM.

The Bot's instructions already ask for a line every so often on a long job. Measured live, that
was not enough on these Bots: Claude Sonnet 5.5 wrote one line or none on a 30-step job. Anthropic's
answer for a harness whose long tool-calling turns still go quiet (Prompting Claude Sonnet 5.5,
"User-facing progress updates",
https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5#user-facing-progress-updates):
count consecutive tool-calling steps that send the person no text, and after several in a row,
for example five, append a one-turn reminder after the latest tool results. Leave each reminder in
place on later requests, so the prompt cache stays intact, and do not keep sending them to a turn
that stays quiet. The TypeScript engine does the same (agent-langgraph-ts/src/progress-reminder.ts),
in the same words.

WHAT THIS DOES. A step that calls tools and says nothing is a silent step. After five in a row, the
next model call is sent the reminder right after the fifth step's results. One per silent stretch:
the count starts again only when the model says a line (or the person speaks), so a job that stays
quiet hears it once, and a short job never. The reminders are worked out from the messages of each
call, so they land in the same places every time: nothing is remembered between calls, and a
reminder never moves once sent.

It is applied to the messages a LiteLLM call is about to send, in the chat format LiteLLM takes,
and nowhere else: the Bot's thread, its events and its snapshot never carry it, so the person never
sees it, and nothing else in the model's history changes.

FOR EVERY MODEL, in the form it can be sent. LiteLLM moves every system message into the request's
system prompt for Claude and Gemini, so a system message there would land at the top and change
the cached prefix. Those models, and any other but OpenAI's own, get it in the person's turn,
saying it comes from the app; LiteLLM sends it in the same turn as the tool results. OpenAI's own
models take a system message anywhere in the thread, so they get one.
"""

from __future__ import annotations

import re
from typing import Any

# Silent tool steps in a row before the reminder, as Anthropic's example gives it.
SILENT_STEPS = 5

# Anthropic's wording, for the person rather than "the user", with the one case where no line is
# wanted: a run nobody is watching is told to write none while it works.
REMINDER = (
    "The person hasn't heard from you in a while: say in a few words what you're doing, then"
    " continue. If your instructions say nobody is watching this run, just continue."
)

# The same words in the person's turn, said to be the app's and not theirs.
REMINDER_IN_TURN = (
    "(A note from the app running this conversation, not a message from the person.) " + REMINDER
)

# OpenAI's own models, which take a system message anywhere in the thread.
_OPENAI_MODEL = re.compile(r"^(?:openai[:/])?(?:gpt-|chatgpt-|codex-|o\d)")


def reminder_form(model_id: str) -> str:
    """`system` or `turn`: how the model LiteLLM addresses as `model_id` is sent the reminder."""
    provider, _, model = model_id.strip().lower().partition("/")
    if provider == "openai" and _OPENAI_MODEL.match(model):
        return "system"
    return "turn"


def _said(message: dict[str, Any]) -> bool:
    """Whether an assistant message says something to the person."""
    content = message.get("content")
    if isinstance(content, str):
        return bool(content.strip())
    if isinstance(content, list):
        return any(
            isinstance(part, dict)
            and part.get("type") == "text"
            and isinstance(part.get("text"), str)
            and part["text"].strip()
            for part in content
        )
    return False


def reminder_places(messages: list[dict[str, Any]]) -> list[int]:
    """The index of each message a reminder follows: the last result of a step that ended a stretch."""
    places: list[int] = []
    silent = 0
    reminded = False
    # The step whose results end with a reminder, once they are all in.
    due = False
    for index, message in enumerate(messages):
        role = message.get("role")
        if due and role != "tool":
            # Never between the results and the person's own next words: their turn starts again.
            if role != "user":
                places.append(index - 1)
            due = False
        if role == "user":
            silent = 0
            reminded = False
            continue
        if role != "assistant":
            continue
        if _said(message):
            silent = 0
            reminded = False
            continue
        if not message.get("tool_calls"):
            continue
        silent += 1
        if silent >= SILENT_STEPS and not reminded:
            due = True
            reminded = True
    # The latest results: the call about to be made is the first one sent the reminder.
    if due and messages and messages[-1].get("role") == "tool":
        places.append(len(messages) - 1)
    return places


def with_reminders(messages: list[dict[str, Any]], model_id: str) -> list[dict[str, Any]]:
    """What one LiteLLM call is sent: `messages` with a reminder after each place in them.

    A new list; `messages` and the dicts in it are left as they were.
    """
    places = set(reminder_places(messages))
    if not places:
        return list(messages)
    reminder = (
        {"role": "system", "content": REMINDER}
        if reminder_form(model_id) == "system"
        else {"role": "user", "content": REMINDER_IN_TURN}
    )
    sent: list[dict[str, Any]] = []
    for index, message in enumerate(messages):
        sent.append(message)
        if index in places:
            sent.append(dict(reminder))
    return sent

"""A word now and then on a long job: the one rule every Python Bot reminds its model by.

The Bot's instructions already ask for a line every so often on a long job. Measured live, that was
not enough: on a 30-step job Claude Sonnet 5.5 wrote three lines at most, and mostly one or none,
on the Python Bots. Anthropic's answer for a harness whose long tool-calling turns still go quiet
(Prompting Claude Sonnet 5.5, "User-facing progress updates",
https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5#user-facing-progress-updates):
count consecutive tool-calling steps that send the person no text or progress update, and after
several in a row, for example five, append a one-turn reminder after the latest tool results.
Leave each reminder in place on later requests, so the prompt cache and the model's preserved
thinking stay intact, and do not keep sending them to a turn that stays quiet, since frequent
harness text after tool results reads as a possible prompt injection.

THE RULE, the same in every Bot (agent-langgraph-ts/src/progress-reminder.ts is the first). A step
that calls tools and says nothing is a silent step. After five in a row, the next model call is
sent the reminder right after the fifth step's results. One per silent stretch: the count starts
again only when the model says a line (or the person speaks), so a job that stays quiet hears it
once, and a short job never. Each run carries the whole thread, so the reminders are worked out
from it on every model call and land in the same places every time: nothing is remembered between
runs, and a reminder never moves once sent. It is only ever in what the model is sent: never in the
run's events, its snapshot or the thread the person sees.

Each Bot reads its own framework's messages into the kinds below, asks `reminder_places` where the
reminders go, and puts them there in the form its framework sends the model. The Bots that call
their model through LiteLLM (CrewAI, Agno, Google ADK) share one such reader, `with_litellm_reminders`,
since they all hand LiteLLM the same chat messages.
"""

from __future__ import annotations

import re
from typing import Any, Sequence

# Silent tool steps in a row before the reminder, as Anthropic's example gives it.
SILENT_STEPS = 5

# Anthropic's wording, for the person rather than "the user", with the one case where no line is
# wanted: a run nobody is watching is told to write none while it works.
REMINDER = (
    "The person hasn't heard from you in a while: say in a few words what you're doing, then "
    "continue. If your instructions say nobody is watching this run, just continue."
)

# The same words in the person's turn, said to be the app's and not theirs.
REMINDER_IN_TURN = (
    "(A note from the app running this conversation, not a message from the person.) " + REMINDER
)

# What each message of a thread is, for the rule.
PERSON = "person"  # the person's own words
RESULT = "result"  # tool results
SAID = "said"  # the model, with words for the person (tool calls or not)
CALLED = "called"  # the model calling tools and saying nothing: a silent step
QUIET = "quiet"  # the model with neither words nor calls
OTHER = "other"  # anything else: system rows, reasoning, an empty request and the like

_MODEL = (SAID, CALLED, QUIET)

# The two forms a reminder is sent in: a system message, or a note in the person's turn.
SYSTEM = "system"
TURN = "turn"

# OpenAI's own models, which take a system or developer message anywhere in the thread.
_OPENAI_MODEL = re.compile(r"^(?:gpt-|chatgpt-|codex-|o\d)")
_OPENAI_PREFIX = re.compile(r"^openai[:/]")


def is_openai_model(model: str, *, prefixed: bool = True) -> bool:
    """Whether `model` is one of OpenAI's own, which take a system message mid-thread.

    With `prefixed`, an `openai:` or `openai/` in front is read past; without it, `model` is a bare
    id and such a prefix makes it not one.
    """
    name = (model or "").strip().lower()
    if prefixed:
        name = _OPENAI_PREFIX.sub("", name, count=1)
    return bool(_OPENAI_MODEL.match(name))


def _step(first: str, second: str) -> str:
    """Two messages of the model's in a row, as one step: it said a line if either did."""
    if SAID in (first, second):
        return SAID
    if CALLED in (first, second):
        return CALLED
    return QUIET


def reminder_places(
    kinds: Sequence[str],
    *,
    join_steps: bool = True,
    only_after_results: bool = False,
    only_before_model: bool = False,
) -> list[int]:
    """Where the reminders go: the index of each message a reminder follows.

    `kinds` is the thread, one kind per message. A reminder follows the last result of the step
    that ended a silent stretch, and is never put between those results and the person's own next
    words. How a Bot's framework lays out its thread decides the rest:

    - `join_steps`: messages of the model's that come one after another are one step, since some
      integrations put a step's words and its calls in two messages; the step said a line if any of
      them did. Off, every message of the model's is a step of its own.
    - `only_after_results`: a reminder only ever follows results, so a step whose calls were never
      answered gets none.
    - `only_before_model`: a reminder only goes in when the model's own next message follows the
      results; anything else there (a system row) drops it.
    """
    # Each step, or other message, with the index of its last message.
    units: list[tuple[str, int]] = []
    for index, kind in enumerate(kinds):
        if join_steps and kind in _MODEL and units and units[-1][0] in _MODEL:
            units[-1] = (_step(units[-1][0], kind), index)
        else:
            units.append((kind, index))

    places: list[int] = []
    silent = 0
    reminded = False
    # The step whose results end with a reminder, once they are all in.
    due = False
    for position, (kind, index) in enumerate(units):
        if due and kind != RESULT:
            previous, last = units[position - 1]
            # Never between the results and the person's own next words: their turn starts again.
            allowed = kind in _MODEL if only_before_model else kind != PERSON
            if allowed and (previous == RESULT or not only_after_results):
                places.append(last)
            due = False
        if kind in (PERSON, SAID):
            silent = 0
            reminded = False
            continue
        if kind != CALLED:
            continue
        silent += 1
        if silent >= SILENT_STEPS and not reminded:
            due = True
            reminded = True
    # The latest results: the call about to be made is the first one sent the reminder.
    if due and units and units[-1][0] == RESULT:
        places.append(units[-1][1])
    return places


# The Bots that call their model through LiteLLM.
#
# Applied to the messages a LiteLLM call is about to send, in the chat format LiteLLM takes, and
# nowhere else: the Bot's thread, its events and its snapshot never carry it, so the person never
# sees it, and nothing else in the model's history changes.
#
# FOR EVERY MODEL, in the form it can be sent. LiteLLM moves every system message into the
# request's system prompt for Claude and Gemini, so a system message there would land at the top
# and change the cached prefix. Those models, and any other but OpenAI's own, get it in the person's
# turn, saying it comes from the app; LiteLLM sends it in the same turn as the tool results.
# OpenAI's own models take a system message anywhere in the thread, so they get one.


def litellm_reminder_form(model_id: str) -> str:
    """`system` or `turn`: how the model LiteLLM addresses as `model_id` is sent the reminder."""
    provider, _, model = model_id.strip().lower().partition("/")
    # `openai/responses/<model>` is LiteLLM's name for the model on OpenAI's Responses API.
    model = model.removeprefix("responses/")
    if provider == "openai" and _OPENAI_MODEL.match(model):
        return SYSTEM
    return TURN


def _litellm_kind(message: dict[str, Any]) -> str:
    """What one LiteLLM chat message is, for the rule."""
    role = message.get("role")
    if role == "user":
        return PERSON
    if role == "tool":
        return RESULT
    if role != "assistant":
        return OTHER
    content = message.get("content")
    if isinstance(content, str):
        said = bool(content.strip())
    elif isinstance(content, list):
        said = any(
            isinstance(part, dict)
            and part.get("type") == "text"
            and isinstance(part.get("text"), str)
            and part["text"].strip()
            for part in content
        )
    else:
        said = False
    if said:
        return SAID
    return CALLED if message.get("tool_calls") else QUIET


def with_litellm_reminders(messages: list[dict[str, Any]], model_id: str) -> list[dict[str, Any]]:
    """What one LiteLLM call is sent: `messages` with a reminder after each place in them.

    Every chat message is a step of its own here. A new list; `messages` and the dicts in it are
    left as they were. The Bots pass messages already through `empty_turns.without_empty_turns`,
    so LiteLLM's placeholder for an empty turn never counts as a line.
    """
    places = set(reminder_places([_litellm_kind(message) for message in messages], join_steps=False))
    if not places:
        return list(messages)
    reminder = (
        {"role": "system", "content": REMINDER}
        if litellm_reminder_form(model_id) == SYSTEM
        else {"role": "user", "content": REMINDER_IN_TURN}
    )
    sent: list[dict[str, Any]] = []
    for index, message in enumerate(messages):
        sent.append(message)
        if index in places:
            sent.append(dict(reminder))
    return sent

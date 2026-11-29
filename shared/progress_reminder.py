"""A word now and then on a long job: the rule the Python Bots share for when to remind the model.

The Bot's instructions already ask for a line every so often on a long job. Measured live, that was
not enough on the Pydantic AI, Microsoft Agent Framework and Strands Bots: Claude Sonnet 5.5 wrote
one line, at the start, on a 30-step job (two at most on Strands). Anthropic's answer for a harness
whose long tool-calling turns still go quiet (Prompting Claude Sonnet 5.5, "User-facing progress
updates",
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
reminders go, and puts them there in the form its framework sends the model.
"""

from __future__ import annotations

import re
from typing import Sequence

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
OTHER = "other"  # anything else: system rows and the like

_MODEL = (SAID, CALLED, QUIET)

# OpenAI's own models, which take a system or developer message anywhere in the thread.
_OPENAI_MODEL = re.compile(r"^(?:openai[:/])?(?:gpt-|chatgpt-|codex-|o\d)")


def is_openai_model(model: str) -> bool:
    """Whether `model` is one of OpenAI's own, which take a system message mid-thread."""
    return bool(_OPENAI_MODEL.match((model or "").strip().lower()))


def reminder_places(kinds: Sequence[str]) -> list[int]:
    """Where the reminders go: the index of each message a reminder follows.

    `kinds` is the thread, one kind per message. Messages of the model's that come one after
    another are one step (some integrations put a step's words and its calls in two messages), and
    the step said a line if any of them did. A reminder follows the last result of the step that
    ended a silent stretch, and never sits between those results and the person's own next words.
    """
    # The steps and everything else, each with the index of its last message.
    units: list[tuple[str, int]] = []
    for index, kind in enumerate(kinds):
        if kind in _MODEL and units and units[-1][0] in _MODEL and index == units[-1][1] + 1:
            previous = units[-1][0]
            merged = SAID if SAID in (previous, kind) else CALLED if CALLED in (previous, kind) else QUIET
            units[-1] = (merged, index)
        else:
            units.append((kind, index))

    places: list[int] = []
    silent = 0
    reminded = False
    # The step whose results end with a reminder, once they are all in.
    due = False
    for position, (kind, index) in enumerate(units):
        if due and kind != RESULT:
            # Never between the results and the person's own next words: their turn starts again.
            if kind != PERSON:
                places.append(units[position - 1][1])
            due = False
        if kind == PERSON:
            silent = 0
            reminded = False
            continue
        if kind == SAID:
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
